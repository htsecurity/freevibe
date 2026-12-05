/**
 * `write_file` (spec §4.1, §4.3) and the write path both writing tools share.
 *
 * - **Plan, then commit.** `prepare` reads the file, checks the ledger, the write guard and the size,
 *   and builds the diff from the exact bytes to write. `execute` writes those same bytes, after
 *   checking that the file still has the content the plan was built on.
 * - **Atomic writes.** New files open with `wx`. Overwrites go to a temp file in the same folder (with
 *   the old mode), then `rename`. A symlink at the target is refused (`lstat`). After `mkdir -p` the
 *   parent is re-`realpath`ed (§4.4).
 * - **Permissions** (§5.1, §15.4 file rows): plan mode refuses; a sandbox session edits its copy
 *   without asking; auto-edit does not ask; ask mode asks with the diff.
 */
import { randomBytes } from "node:crypto";
import { chmod, lstat, mkdir, open, realpath, rename, stat, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, sep } from "node:path";
import { z } from "zod";
import { confirmParentInside } from "../fs/confine.js";
import { REDACTED, redactedMarkerError } from "../fs/secret-set.js";
import { buildFileDiff } from "../diff.js";
import type { AnswerOrigin, FileDiff, PreparedCall, Redactor, Tool, ToolContext, ToolDef, ToolResult } from "../types.js";
import { parseToolArgs, type ToolArgSpec } from "./coerce.js";
import { CHANGED_SINCE_READ, fingerprintOf, ledgerRefusal, sha1Of } from "./file-ledger.js";
import {
  displayPath,
  failure,
  hardenedReadMessage,
  readHardened,
  redactedView,
  resolveTarget,
  type FileToolDeps,
  type HardenedFile,
  type HiddenGap,
  type RedactedView,
} from "./read-file.js";
import { MAX_WRITE_BYTES } from "./truncate.js";

/* ───────────────────────── Shared write path ───────────────────────── */

/** The undo journal as the writing tools see it (src/agent/undo.ts implements it). */
export interface UndoRecorder {
  /** Saves what the file held before its first change in this turn (`undefined`: it did not exist). */
  recordOriginal(real: string, rel: string, original: Uint8Array | undefined): Promise<void>;
  /** The bytes now on disk after a change (so /deshacer can tell whether the user changed it since). */
  recordWritten(real: string, written: Uint8Array): Promise<void>;
  /** The write after `recordOriginal` failed: drops the entry unless an earlier write of this turn succeeded. */
  discardOriginal(real: string): Promise<void>;
}

export interface WriteToolDeps extends FileToolDeps {
  readonly undo?: UndoRecorder;
}

export const PLAN_MODE_REFUSAL = "Plan mode: describe the change instead.";
export const TOO_LARGE_CONTENT = `The content is larger than ${MAX_WRITE_BYTES / 1024 / 1024} MB; write it in smaller parts (append=true).`;

export type WriteDecision = "ask" | "auto" | "refuse";

/**
 * §5.1 and the §15.4 file rows. Who may skip the prompt is decided here from the mode and the executor
 * kind. A sandbox session edits its copy without asking only while the tools' root, the executor's root
 * and the deny context's root are one folder; otherwise it fails closed to a prompt.
 */
export function writeDecision(context: ToolContext, denyRoot: string): WriteDecision {
  if (context.mode === "plan") return "refuse";
  if (context.executor.kind === "sandbox") return context.executor.root === context.root && denyRoot === context.root ? "auto" : "ask";
  return context.mode === "auto-edit" ? "auto" : "ask";
}

/** Where an edit landed in the new text (edit_file's result message). */
export interface EditRegion {
  readonly firstLine: number;
  readonly lastLine: number;
  readonly count: number;
  /** Lines added and removed between the redacted views (§4.6: the raw diff could tell a right guess). */
  readonly shownAdded: number;
  readonly shownRemoved: number;
}

export interface PlannedWrite {
  readonly real: string;
  readonly rel: string;
  /** The file as read when planning; undefined for a new file. */
  readonly before?: HardenedFile;
  readonly after: Buffer;
  readonly diff: FileDiff;
  readonly region?: EditRegion;
  /** One more sentence for the result (write_file append: the line break added before the content). */
  readonly note?: string;
}

export type PlanResult = { readonly ok: true; readonly plan: PlannedWrite } | { readonly ok: false; readonly message: string };
export type WriteOutcome = { readonly ok: true; readonly mtimeMs: number } | { readonly ok: false; readonly message: string };

const codeOf = (error: unknown): string | undefined =>
  typeof error === "object" && error !== null && "code" in error && typeof error.code === "string" ? error.code : undefined;

async function writeNew(real: string, bytes: Uint8Array): Promise<string | undefined> {
  try {
    const handle = await open(real, "wx", 0o666);
    try {
      await handle.writeFile(bytes);
    } finally {
      await handle.close();
    }
    return undefined;
  } catch (error) {
    return codeOf(error) === "EEXIST" ? "The file was created by something else meanwhile; read it first." : "The file could not be written.";
  }
}

async function replaceExisting(real: string, bytes: Uint8Array): Promise<string | undefined> {
  const info = await lstat(real).catch(() => undefined);
  if (info === undefined) return "The file disappeared before it could be written; nothing was written.";
  if (info.isSymbolicLink()) return "The target is a symbolic link; it was not changed.";
  if (!info.isFile()) return "The target is not a regular file; it was not changed.";
  const temp = join(dirname(real), `.${basename(real)}.fv-${randomBytes(6).toString("hex")}.tmp`);
  try {
    await writeFile(temp, bytes, { flag: "wx", mode: info.mode & 0o777 });
    await chmod(temp, info.mode & 0o777); // the umask narrowed the mode given to writeFile
    await rename(temp, real);
    return undefined;
  } catch {
    await unlink(temp).catch(() => undefined);
    return "The file could not be written.";
  }
}

/**
 * Writes `bytes` at a confined path (`real` from confinePath). `isNew` chooses `wx` or temp + rename.
 * Used by write_file, edit_file and /deshacer.
 */
export async function writeBytesConfined(root: string, real: string, bytes: Uint8Array, isNew: boolean): Promise<WriteOutcome> {
  try {
    await mkdir(dirname(real), { recursive: true });
  } catch {
    return { ok: false, message: "The folder for this file could not be created." };
  }
  if (!(await confirmParentInside(root, real))) return { ok: false, message: "The folder changed while writing; nothing was written." };
  const problem = isNew ? await writeNew(real, bytes) : await replaceExisting(real, bytes);
  if (problem !== undefined) return { ok: false, message: problem };
  const info = await stat(real).catch(() => undefined);
  return { ok: true, mtimeMs: info?.mtimeMs ?? Date.now() };
}

/** Reads the current file for a plan; `undefined` file when the target does not exist yet. */
export async function readForPlan(real: string, exists: boolean, rel: string): Promise<{ readonly ok: true; readonly file?: HardenedFile } | { readonly ok: false; readonly message: string }> {
  if (!exists) return { ok: true };
  const read = await readHardened(real);
  if (read.ok) return { ok: true, file: read.file };
  return { ok: false, message: hardenedReadMessage(read.error, rel) };
}

/** Writes a plan: re-checks the content it was built on, journals the original, writes, records the ledger. */
export async function commitPlan(deps: WriteToolDeps, context: ToolContext, plan: PlannedWrite): Promise<WriteOutcome> {
  const current = await readForPlan(plan.real, plan.before !== undefined, plan.rel);
  if (!current.ok) return current;
  if (plan.before !== undefined && (current.file === undefined || sha1Of(current.file.bytes) !== sha1Of(plan.before.bytes))) {
    return { ok: false, message: CHANGED_SINCE_READ };
  }
  await deps.undo?.recordOriginal(plan.real, plan.rel, plan.before?.bytes);
  const written = await writeBytesConfined(context.root, plan.real, plan.after, plan.before === undefined);
  if (!written.ok) {
    await deps.undo?.discardOriginal(plan.real);
    return written;
  }
  await deps.undo?.recordWritten(plan.real, plan.after);
  deps.ledger.record(plan.real, fingerprintOf(plan.after, written.mtimeMs));
  return written;
}

/** The shared prepare tail: plan mode, permission prompt or none, and the plan kept for execute. */
export function preparedWrite<A extends object>(
  tool: "write_file" | "edit_file",
  args: A,
  decision: WriteDecision,
  requestedBy: AnswerOrigin,
  plan: PlanResult,
  plans: WeakMap<object, PlannedWrite>,
): PreparedCall<A> {
  if (!plan.ok) return { name: tool, args, refusal: plan.message };
  plans.set(args, plan.plan);
  return decision === "ask"
    ? { name: tool, args, permission: { kind: "file", tool, diff: plan.plan.diff, requestedBy } }
    : { name: tool, args };
}

/**
 * §4.3: a symlink is never written through, even one whose target is inside the project. The name the
 * model gave must not itself be a link; folders above it may be. The name is looked up in its folder as
 * the OS resolves it (`..` physically, as confinePath does), so `jump/../link.ts` with `jump` a link
 * checks the `link.ts` that is really meant.
 */
export async function symlinkProblem(root: string, input: string): Promise<string | undefined> {
  const raw = isAbsolute(input) ? input : `${root}${sep}${input}`;
  const folder = await realpath(dirname(raw)).catch(() => undefined);
  if (folder === undefined) return undefined; // a new folder holds no link yet; the write re-checks its parent
  const info = await lstat(join(folder, basename(raw))).catch(() => undefined);
  return info?.isSymbolicLink() === true ? `${input} is a symbolic link; change the file it points to instead.` : undefined;
}

/* ───────────────────────── Secret lines (§4.6, lead redesign) ───────────────────────── */
//
// A line that holds hidden text is read-only to the agent. Secret lines are every line a `guardGaps`
// range touches (every place hidden text can lie, so an ambiguous placement fails closed) and every line
// of the redacted view that shows the marker (a literal `[redacted]` looks the same to the model). Lines
// one hidden range spans (a PEM block) form one block.
// - edit_file matches on the redacted view (edit-match.ts), so a guess at a secret is an ordinary miss.
//   A change may delete a whole block, or leave it byte-identical with a line break (or the file's
//   edge) on both sides; anything else that touches it is refused with SECRET_LINE_REFUSAL.
// - write_file overwrite of a file with a secret line is refused; create is unaffected; append starts on
//   a new line when the last line is a secret line without one.
// - After any change, each kept block must show exactly as before in the redacted view of the new text,
//   and no other line of that view may show the marker: a file that keeps a secret gets no new hidden
//   text. Without the second rule, new hidden text right after a probe line let the model test where
//   read_file places the shown text between two hidden stretches (`hiddenGaps`, first fit), and so test
//   a PEM line's first characters one at a time (round 3 review).
// - Not a guarantee: placement is inferred from `redact()` output. Shown lines the model rewrites
//   between two hidden stretches that already exist can still be placed inside the first one when they
//   equal whole lines of it. Exact ranges from the Redactor would remove the inference (decisions.md).

export const SECRET_LINE_REFUSAL = "That line holds a secret, so freevibe cannot change it. Ask the user to edit it by hand.";
export const SECRET_OVERWRITE_REFUSAL =
  "This file holds a secret, so freevibe cannot replace it whole; use edit_file for the other lines. Ask the user to edit the secret by hand.";
export const APPEND_NEWLINE_NOTE = "A line break was added first, because the file's last line holds a secret.";

/** Consecutive secret lines: [start, end) runs from the first line's start to the last line's end (before its newline). */
export interface SecretBlock extends HiddenGap {
  readonly firstLine: number;
  readonly lastLine: number;
}

/** A text with its redacted view and secret blocks. */
export interface SecretMap {
  readonly text: string;
  readonly view: RedactedView;
  readonly blocks: readonly SecretBlock[];
}

/** Offsets where each line of `text` starts. */
function lineStarts(text: string): readonly number[] {
  const starts = [0];
  for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) starts.push(i + 1);
  return starts;
}

/** 0-based line of offset `at`. */
function lineOf(starts: readonly number[], at: number): number {
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if ((starts[mid] ?? 0) <= at) low = mid;
    else high = mid - 1;
  }
  return low;
}

/** Sorted line intervals with overlapping ones joined. */
function mergeLines(intervals: ReadonlyArray<readonly [number, number]>): ReadonlyArray<readonly [number, number]> {
  const merged: Array<readonly [number, number]> = [];
  for (const [first, last] of [...intervals].sort((x, y) => x[0] - y[0])) {
    const previous = merged[merged.length - 1];
    if (previous === undefined || first > previous[1]) merged.push([first, last]);
    else merged[merged.length - 1] = [previous[0], Math.max(previous[1], last)];
  }
  return merged;
}

/**
 * The secret lines of `text` as merged line intervals. `view.shown` is built from `text` (`maskGaps`), so
 * it has the same lines, and every line without a marker is the text's own line.
 */
function secretLines(view: RedactedView, starts: readonly number[]): ReadonlyArray<readonly [number, number]> {
  const marked = view.shown.split("\n").flatMap((line, i) => (line.includes(REDACTED) ? [[i, i] as const] : []));
  return mergeLines([...view.guard.map((gap) => [lineOf(starts, gap.start), lineOf(starts, gap.end)] as const), ...marked]);
}

/** The redacted view of `text` and its secret blocks. */
export function secretMap(text: string, redactor: Redactor): SecretMap {
  const view = redactedView(text, redactor);
  const starts = lineStarts(text);
  const lineEnd = (line: number): number => (starts[line + 1] ?? text.length + 1) - 1;
  const blocks = secretLines(view, starts).map(([firstLine, lastLine]) => ({ start: starts[firstLine] ?? 0, end: lineEnd(lastLine), firstLine, lastLine }));
  return { text, view, blocks };
}

interface KeptBlock {
  readonly block: SecretBlock;
  /** Where the block starts in the new text. */
  readonly at: number;
}

/**
 * Blocks that `spans` (sorted, disjoint, each replaced by a text of `replacementLength`) leave untouched,
 * with their new offsets; undefined when a span touches a block without covering all of it.
 */
function keptBlocks(blocks: readonly SecretBlock[], spans: readonly HiddenGap[], replacementLength: number): readonly KeptBlock[] | undefined {
  const kept: KeptBlock[] = [];
  let next = 0;
  let shift = 0;
  for (const block of blocks) {
    for (let span = spans[next]; span !== undefined && span.end <= block.start; span = spans[next]) {
      shift += replacementLength - (span.end - span.start);
      next += 1;
    }
    const span = spans[next];
    const touches = span !== undefined && span.start < block.end && span.end > block.start;
    if (!touches) kept.push({ block, at: block.start + shift });
    else if (span.start > block.start || span.end < block.end) return undefined;
  }
  return kept;
}

/** The new text with its line starts, and both texts' redacted views split into lines. */
interface ChangeLines {
  readonly after: string;
  readonly afterStarts: readonly number[];
  readonly beforeShown: readonly string[];
  readonly afterShown: readonly string[];
}

/**
 * Is a kept block still whole lines with the same bytes, and shown the same way, in the new text?
 * Returns the block's lines in the new text, or undefined when it is not.
 */
function keptIntact(before: SecretMap, lines: ChangeLines, kept: KeptBlock): readonly [number, number] | undefined {
  const { after, afterStarts, beforeShown, afterShown } = lines;
  const { block, at } = kept;
  const end = at + (block.end - block.start);
  if (after.slice(at, end) !== before.text.slice(block.start, block.end)) return undefined;
  if ((at > 0 && after[at - 1] !== "\n") || (end < after.length && after[end] !== "\n")) return undefined;
  const firstLine = lineOf(afterStarts, at);
  for (let i = 0; i <= block.lastLine - block.firstLine; i += 1) {
    if (afterShown[firstLine + i] !== beforeShown[block.firstLine + i]) return undefined;
  }
  return [firstLine, firstLine + block.lastLine - block.firstLine];
}

/** Does a line of the new text's redacted view outside `keptLines` (sorted, disjoint) show the marker? */
function showsNewHiddenText(afterShown: readonly string[], keptLines: ReadonlyArray<readonly [number, number]>): boolean {
  let next = 0;
  return afterShown.some((line, i) => {
    while ((keptLines[next]?.[1] ?? Infinity) < i) next += 1;
    const inside = (keptLines[next]?.[0] ?? Infinity) <= i;
    return !inside && line.includes(REDACTED);
  });
}

/**
 * The secret-line rule for one change (module section comment): `spans` of `before.text`, each replaced
 * by `replacement`, give `after`. SECRET_LINE_REFUSAL, or undefined when the change is allowed.
 */
export function secretLinesError(before: SecretMap, spans: readonly HiddenGap[], replacement: string, after: string, redactor: Redactor): string | undefined {
  if (before.blocks.length === 0) return undefined;
  const kept = keptBlocks(before.blocks, spans, replacement.length);
  if (kept === undefined) return SECRET_LINE_REFUSAL;
  if (kept.length === 0) return undefined;
  const lines: ChangeLines = {
    after,
    afterStarts: lineStarts(after),
    beforeShown: before.view.shown.split("\n"),
    afterShown: redactedView(after, redactor).shown.split("\n"),
  };
  const keptLines = kept.map((item) => keptIntact(before, lines, item));
  if (keptLines.some((range) => range === undefined)) return SECRET_LINE_REFUSAL;
  const whole = keptLines.filter((range): range is readonly [number, number] => range !== undefined);
  return showsNewHiddenText(lines.afterShown, whole) ? SECRET_LINE_REFUSAL : undefined;
}

/** Does the last line of `map.text` hold a secret while the text has no final newline? */
export function endsInSecretLine(map: SecretMap): boolean {
  const last = map.blocks[map.blocks.length - 1];
  return !map.text.endsWith("\n") && last !== undefined && last.end === map.text.length;
}

/**
 * The ledger rule for changing an existing file (§4.3): overwriting an empty file needs no read;
 * appending to an existing file, even an empty one, does.
 */
export function ledgerProblem(deps: FileToolDeps, real: string, file: HardenedFile | undefined, append: boolean): string | undefined {
  if (file === undefined || (file.bytes.byteLength === 0 && !append)) return undefined;
  return ledgerRefusal(deps.ledger.check(real, fingerprintOf(file.bytes, file.mtimeMs)));
}

/* ───────────────────────── write_file ───────────────────────── */

export interface WriteFileArgs {
  readonly path: string;
  readonly content: string;
  readonly append?: boolean;
}

const schema = z.object({ path: z.string().min(1), content: z.string(), append: z.boolean().optional() });

const SPEC: ToolArgSpec = {
  tool: "write_file",
  fields: { path: "string", content: "string", append: "boolean" },
  repairable: false,
  expected: "{path: string, content: string, append?: boolean}",
  example: '{"path":"src/hello.ts","content":"export const hello = 1;\\n"}',
};

export const WRITE_FILE_DEF: ToolDef = {
  type: "function",
  function: {
    name: "write_file",
    description:
      "Create a file, or replace a whole file you have read in this session. Good for new or small files. If the content is long, write it in parts with append=true.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string" },
        content: { type: "string" },
        append: { type: "boolean", description: "Add to the end instead of replacing" },
      },
      required: ["path", "content"],
    },
  },
};

type NewContent = { readonly ok: true; readonly after: Buffer; readonly lineBreakAdded: boolean } | { readonly ok: false; readonly message: string };

/** An append under the secret-line rule: a new line first when the last line is a secret line without one. */
function appendContent(before: HardenedFile, content: Buffer, map: SecretMap, redactor: Redactor): NewContent {
  const lineBreakAdded = endsInSecretLine(map);
  const after = Buffer.concat([before.bytes, ...(lineBreakAdded ? [Buffer.from("\n")] : []), content]);
  const afterText = after.toString("utf8");
  if (map.blocks.length > 0 && !afterText.startsWith(map.text)) return { ok: false, message: SECRET_LINE_REFUSAL }; // the old end decodes differently
  const end = { start: map.text.length, end: map.text.length };
  const problem = secretLinesError(map, [end], afterText.slice(map.text.length), afterText, redactor);
  return problem === undefined ? { ok: true, after, lineBreakAdded } : { ok: false, message: problem };
}

/** The bytes a write_file call would leave (create, overwrite or append), or why it is refused (§4.6). */
function newContent(before: HardenedFile | undefined, content: Buffer, append: boolean, redactor: Redactor): NewContent {
  if (before === undefined) return { ok: true, after: content, lineBreakAdded: false };
  const map = secretMap(before.bytes.toString("utf8"), redactor);
  if (append) return appendContent(before, content, map, redactor);
  return map.blocks.length > 0 ? { ok: false, message: SECRET_OVERWRITE_REFUSAL } : { ok: true, after: content, lineBreakAdded: false };
}

async function planWrite(deps: WriteToolDeps, args: WriteFileArgs, context: ToolContext): Promise<PlanResult> {
  const content = Buffer.from(args.content, "utf8");
  if (content.byteLength > MAX_WRITE_BYTES) return { ok: false, message: TOO_LARGE_CONTENT };
  const resolved = await resolveTarget(deps, context, args.path);
  if (!resolved.ok) return resolved;
  const { target } = resolved;
  const rel = displayPath(target);
  const link = await symlinkProblem(context.root, args.path);
  if (link !== undefined) return { ok: false, message: link };
  const current = await readForPlan(target.real, target.exists, rel);
  if (!current.ok) return current;
  const problem = ledgerProblem(deps, target.real, current.file, args.append === true);
  if (problem !== undefined) return { ok: false, message: problem };
  const before = current.file;
  const next = newContent(before, content, args.append === true, context.redactor);
  if (!next.ok) return next;
  const beforeText = before?.bytes.toString("utf8");
  const afterText = next.after.toString("utf8");
  const marker = redactedMarkerError(beforeText, afterText);
  if (marker !== undefined) return { ok: false, message: marker };
  const diff = buildFileDiff(rel, beforeText, afterText);
  return { ok: true, plan: { real: target.real, rel, ...(before ? { before } : {}), after: next.after, diff, ...(next.lineBreakAdded ? { note: APPEND_NEWLINE_NOTE } : {}) } };
}

function writeMessage(args: WriteFileArgs, plan: PlannedWrite): string {
  const { added, removed } = plan.diff;
  if (plan.before === undefined) return `Created ${plan.rel} (${added} lines).`;
  if (args.append === true) return `Appended to ${plan.rel} (+${added} lines).${plan.note === undefined ? "" : ` ${plan.note}`}`;
  return `Wrote ${plan.rel} (+${added} −${removed}).`;
}

async function executeWrite(deps: WriteToolDeps, plans: WeakMap<object, PlannedWrite>, args: WriteFileArgs, context: ToolContext): Promise<ToolResult> {
  if (writeDecision(context, deps.deny.root) === "refuse") return failure(PLAN_MODE_REFUSAL);
  const cached = plans.get(args);
  plans.delete(args);
  const planned = cached !== undefined ? { ok: true as const, plan: cached } : await planWrite(deps, args, context);
  if (!planned.ok) return failure(planned.message);
  const written = await commitPlan(deps, context, planned.plan);
  if (!written.ok) return failure(written.message);
  const { diff } = planned.plan;
  return { content: writeMessage(args, planned.plan), ok: true, summary: { es: `+${diff.added} −${diff.removed}`, en: `+${diff.added} −${diff.removed}` }, diff };
}

export function createWriteFileTool(deps: WriteToolDeps): Tool<WriteFileArgs> {
  const plans = new WeakMap<object, PlannedWrite>();
  return {
    name: "write_file",
    kind: "write",
    def: WRITE_FILE_DEF,
    parse: (raw) => parseToolArgs(SPEC, schema, raw),
    prepare: async (args, context, requestedBy) => {
      const decision = writeDecision(context, deps.deny.root);
      if (decision === "refuse") return { name: "write_file", args, refusal: PLAN_MODE_REFUSAL };
      return preparedWrite("write_file", args, decision, requestedBy, await planWrite(deps, args, context), plans);
    },
    execute: (args, context) => executeWrite(deps, plans, args, context),
  };
}
