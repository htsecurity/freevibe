/**
 * `edit_file` (spec §4.1, §4.3): str_replace on a file the agent has read.
 *
 * The file is read with the hardened read (A13.3) and must be valid UTF-8 text. A BOM is removed and
 * put back; a file with CRLF line breaks is matched on its LF view and written back with its own
 * endings (all CRLF, or line by line for a file that mixes CRLF and LF).
 * old_string is matched against the redacted view of that LF view, the text read_file shows (§4.6
 * secret lines): a guess at a hidden secret is an ordinary miss. The matched spans are mapped back to the
 * raw text and replaced there, under the secret-line rule (write-file.ts). Matching is edit-match.ts.
 * The write path (plan, permission, atomic write, undo, ledger) is shared with write_file.
 */
import { z } from "zod";
import { redactedMarkerError } from "../fs/secret-set.js";
import { buildFileDiff, diffLines } from "../diff.js";
import type { Tool, ToolContext, ToolDef, ToolResult } from "../types.js";
import { parseToolArgs, type ToolArgSpec } from "./coerce.js";
import { fingerprintOf, ledgerRefusal } from "./file-ledger.js";
import { findEdit, replaceSpans, type Replaced } from "./edit-match.js";
import { displayPath, failure, hardenedReadMessage, looksBinary, rawRange, readHardened, redactedLines, redactedView, resolveTarget, type HiddenGap } from "./read-file.js";
import { READ_MAX_LINE_CHARS, MAX_WRITE_BYTES, cutLine } from "./truncate.js";
import {
  PLAN_MODE_REFUSAL,
  TOO_LARGE_CONTENT,
  commitPlan,
  preparedWrite,
  SECRET_LINE_REFUSAL,
  secretLinesError,
  secretMap,
  symlinkProblem,
  writeDecision,
  type PlanResult,
  type PlannedWrite,
  type WriteToolDeps,
} from "./write-file.js";

export interface EditFileArgs {
  readonly path: string;
  readonly old_string: string;
  readonly new_string: string;
  readonly replace_all?: boolean;
}

const schema = z.object({ path: z.string().min(1), old_string: z.string(), new_string: z.string(), replace_all: z.boolean().optional() });

const SPEC: ToolArgSpec = {
  tool: "edit_file",
  fields: { path: "string", old_string: "string", new_string: "string", replace_all: "boolean" },
  repairable: false,
  expected: "{path: string, old_string: string, new_string: string, replace_all?: boolean}",
  example: '{"path":"src/app.ts","old_string":"const port = 3000;","new_string":"const port = 8080;"}',
};

export const EDIT_FILE_DEF: ToolDef = {
  type: "function",
  function: {
    name: "edit_file",
    description:
      "Replace exact text in a file you have read. old_string must match the file exactly (indentation included, no 'N: ' prefixes) and appear once, unless replace_all is true. To create a file use write_file.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string" },
        old_string: { type: "string" },
        new_string: { type: "string" },
        replace_all: { type: "boolean" },
      },
      required: ["path", "old_string", "new_string"],
    },
  },
};

/** At most this many lines of the new region are echoed in the result (§4.3). */
export const EDIT_ECHO_LINES = 10;

const BOM = "\uFEFF";
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function decodeText(bytes: Uint8Array): string | undefined {
  try {
    return decoder.decode(bytes);
  } catch {
    return undefined;
  }
}

type LineEndings = "lf" | "crlf" | "mixed";

interface TextShape {
  readonly bom: boolean;
  readonly endings: LineEndings;
  /** Without BOM, with LF line breaks. */
  readonly view: string;
  /** Mixed files: for each view line followed by a newline, whether it ended in CRLF. */
  readonly crlfLines: readonly boolean[];
}

function shapeOf(text: string): TextShape {
  const bom = text.startsWith(BOM);
  const body = bom ? text.slice(1) : text;
  const hasCrlf = body.includes("\r\n");
  const endings: LineEndings = !hasCrlf ? "lf" : /(?:^|[^\r])\n/.test(body) ? "mixed" : "crlf";
  const crlfLines = endings === "mixed" ? body.split("\n").slice(0, -1).map((line) => line.endsWith("\r")) : [];
  return { bom, endings, view: hasCrlf ? body.replaceAll("\r\n", "\n") : body, crlfLines };
}

/**
 * A mixed file keeps each untouched line's own ending; a new line takes the ending of the old line just
 * before it (the old and new LF views are aligned with the line diff).
 */
function restoreMixed(shape: TextShape, view: string): string {
  const newLines = view.split("\n");
  const crlf: boolean[] = [];
  let oldIndex = 0;
  let previous = shape.crlfLines[0] ?? false;
  for (const op of diffLines(shape.view.split("\n"), newLines)) {
    if (op.kind !== "insert") {
      previous = shape.crlfLines[oldIndex] ?? previous;
      oldIndex += 1;
    }
    if (op.kind !== "delete") crlf.push(previous);
  }
  return newLines.map((line, i) => (i === newLines.length - 1 ? line : `${line}${crlf[i] === true ? "\r\n" : "\n"}`)).join("");
}

function restoreShape(shape: TextShape, view: string): string {
  const body = shape.endings === "crlf" ? view.replaceAll("\n", "\r\n") : shape.endings === "mixed" ? restoreMixed(shape, view) : view;
  return (shape.bom ? BOM : "") + body;
}

const toView = (shape: TextShape, text: string): string => (shape.endings === "lf" ? text : text.replaceAll("\r\n", "\n"));

type Located = { readonly ok: true; readonly replaced: Replaced; readonly count: number; readonly shownBefore: string } | { readonly ok: false; readonly message: string };

/**
 * Finds the edit in the redacted view of `view`, maps it to raw offsets and applies it there under the
 * secret-line rule (§4.6). A miss is answered from the redacted view alone.
 */
function locateEdit(view: string, args: EditFileArgs, context: ToolContext, toView: (text: string) => string): Located {
  const map = secretMap(view, context.redactor);
  const request = { oldString: toView(args.old_string), newString: toView(args.new_string), replaceAll: args.replace_all === true };
  const found = findEdit(map.view.shown, request);
  if (!found.ok) return { ok: false, message: cutLine(context.redactor.redact(found.message), context.outBudgetChars) };
  const spans = found.spans.map((span) => rawRange(map.view, span.start, span.end));
  if (spans.some((span) => span === undefined)) return { ok: false, message: SECRET_LINE_REFUSAL };
  const raw = spans.filter((span): span is HiddenGap => span !== undefined);
  const replaced = replaceSpans(view, raw, found.newString);
  const secret = secretLinesError(map, raw, found.newString, replaced.text, context.redactor);
  return secret === undefined ? { ok: true, replaced, count: raw.length, shownBefore: map.view.shown } : { ok: false, message: secret };
}

async function planEdit(deps: WriteToolDeps, args: EditFileArgs, context: ToolContext): Promise<PlanResult> {
  if (Buffer.byteLength(args.new_string, "utf8") > MAX_WRITE_BYTES || Buffer.byteLength(args.old_string, "utf8") > MAX_WRITE_BYTES) {
    return { ok: false, message: TOO_LARGE_CONTENT };
  }
  const resolved = await resolveTarget(deps, context, args.path);
  if (!resolved.ok) return resolved;
  const { target } = resolved;
  const rel = displayPath(target);
  if (!target.exists) return { ok: false, message: `File not found: ${rel}. To create a file use write_file.` };
  const link = await symlinkProblem(context.root, args.path);
  if (link !== undefined) return { ok: false, message: link };
  const read = await readHardened(target.real);
  if (!read.ok) return { ok: false, message: hardenedReadMessage(read.error, rel) };
  const stale = ledgerRefusal(deps.ledger.check(target.real, fingerprintOf(read.file.bytes, read.file.mtimeMs)));
  if (stale !== undefined) return { ok: false, message: stale };
  const text = looksBinary(read.file.bytes) ? undefined : decodeText(read.file.bytes);
  if (text === undefined) return { ok: false, message: `${rel} is not UTF-8 text; edit_file cannot change it safely.` };
  const shape = shapeOf(text);
  const edit = locateEdit(shape.view, args, context, (part) => toView(shape, part));
  if (!edit.ok) return edit;
  const next = restoreShape(shape, edit.replaced.text);
  const marker = redactedMarkerError(text, next);
  if (marker !== undefined) return { ok: false, message: marker };
  const shown = buildFileDiff(rel, edit.shownBefore, redactedView(edit.replaced.text, context.redactor).shown);
  const region = { firstLine: edit.replaced.firstLine, lastLine: edit.replaced.lastLine, count: edit.count, shownAdded: shown.added, shownRemoved: shown.removed };
  return { ok: true, plan: { real: target.real, rel, before: read.file, after: Buffer.from(next, "utf8"), diff: buildFileDiff(rel, shape.view, edit.replaced.text), region } };
}

/** `Edited src/a.ts lines 12–14 (+3 −1)` plus at most 10 numbered lines of the new region, redacted. */
function editMessage(plan: PlannedWrite, context: ToolContext): string {
  const region = plan.region ?? { firstLine: 1, lastLine: 1, count: 1, shownAdded: plan.diff.added, shownRemoved: plan.diff.removed };
  const { shownAdded: added, shownRemoved: removed } = region;
  const where = region.count > 1 ? `${region.count} replacements, lines ${region.firstLine}–${region.lastLine}` : `lines ${region.firstLine}–${region.lastLine}`;
  const head = `Edited ${plan.rel} ${where} (+${added} −${removed}).`;
  // The whole file is redacted before the region is cut out and each line cut to 500 characters, and the
  // counts come from the redacted views (§4.6): nothing here tells a right guess from a wrong one.
  const lines = redactedLines(shapeOf(plan.after.toString("utf8")).view, context.redactor);
  const last = Math.min(region.lastLine, region.firstLine + EDIT_ECHO_LINES - 1);
  const echo = lines.slice(region.firstLine - 1, last).map((line, i) => `${region.firstLine + i}: ${cutLine(line, READ_MAX_LINE_CHARS)}`);
  return cutLine(context.redactor.redact([head, ...echo].join("\n")), context.outBudgetChars);
}

async function executeEdit(deps: WriteToolDeps, plans: WeakMap<object, PlannedWrite>, args: EditFileArgs, context: ToolContext): Promise<ToolResult> {
  if (writeDecision(context, deps.deny.root) === "refuse") return failure(PLAN_MODE_REFUSAL);
  const cached = plans.get(args);
  plans.delete(args);
  const planned = cached !== undefined ? { ok: true as const, plan: cached } : await planEdit(deps, args, context);
  if (!planned.ok) return failure(planned.message);
  const written = await commitPlan(deps, context, planned.plan);
  if (!written.ok) return failure(written.message);
  const { diff } = planned.plan;
  return { content: editMessage(planned.plan, context), ok: true, summary: { es: `+${diff.added} −${diff.removed}`, en: `+${diff.added} −${diff.removed}` }, diff };
}

export function createEditFileTool(deps: WriteToolDeps): Tool<EditFileArgs> {
  const plans = new WeakMap<object, PlannedWrite>();
  return {
    name: "edit_file",
    kind: "write",
    def: EDIT_FILE_DEF,
    parse: (raw) => parseToolArgs(SPEC, schema, raw),
    prepare: async (args, context, requestedBy) => {
      const decision = writeDecision(context, deps.deny.root);
      if (decision === "refuse") return { name: "edit_file", args, refusal: PLAN_MODE_REFUSAL };
      return preparedWrite("edit_file", args, decision, requestedBy, await planEdit(deps, args, context), plans);
    },
    execute: (args, context) => executeEdit(deps, plans, args, context),
  };
}
