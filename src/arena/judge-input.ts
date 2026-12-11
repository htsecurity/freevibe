/**
 * What the AI judge reads about each lane (design "Evidence" and "Anonymity"): how the lane ended, the
 * files it changed, the check result, and the contents of its text files. An added file is read whole
 * from the lane copy with the preview's confinement; a modified file is sent as its saved hunks (a small
 * change in a large file must not be lost or eat the budget); an added file that is gone or changed in
 * the copy since the run (the copy is the user's folder) falls back to its saved diff. A saved diff that
 * results.ts cut at its line limit says so in its header and with a marker, and a modified file whose
 * diff was cut is read whole from the copy only when the copy's sha256 is the one the end-of-lane scan
 * saved (an older run without that hash keeps its cut hunks). Binary and deny-listed files are listed,
 * never read.
 *
 * Order and budget: the preview page first, then the lane's files by path, then generated ones
 * (lockfiles, minified files, build and dependency folders: one `npm install` or build would otherwise
 * push the lane's source out of its share). Each file is cut at JUDGE_FILE_CHARS; each entry's share of
 * the total is split among its files the way the total is split among entries, generated files getting
 * only what the others leave; reading stops once a lane is past the whole budget.
 *
 * Every text is redacted with the gateway's secrets and has invisible characters dropped, the lane
 * folders and the contestants' model names scrubbed (a check's stack trace prints the copy path, whose
 * folder is named after the model; a name is hidden only as a whole word, so `command-args` survives a
 * contestant called `command-a`), cannot open or close an `<entry>` delimiter (Cyrillic and Greek look-
 * alikes included), and every line of untrusted text (file contents, check output) starts with
 * UNTRUSTED_LINE, so none can pass for the entry's own framing ("Check result: …", "=== file ===");
 * Unicode line and paragraph separators count as line breaks for that. Cuts always leave a visible marker.
 */
import { createHash } from "node:crypto";
import { realpath } from "node:fs/promises";
import path from "node:path";
import { splitLines } from "../agent/diff.js";
import { isInsideRoot } from "../agent/fs/confine.js";
import { deniedByName } from "../agent/fs/deny.js";
import { redactWith } from "../agent/fs/secret-set.js";
import { readWorkspaceRegularFile } from "../agent/sandbox/workspace/safe-fs.js";
import type { DiffLine, FileDiff } from "../agent/types.js";
import { safeLabel, stripTerminal } from "../lib/sanitize.js";
import { laneFolderName, LANE_FOLDER_PATTERN } from "./paths.js";
import { CHECK_TAIL_CHARS } from "./results.js";
import { loadLaneDiffs } from "./store.js";
import { JUDGE_LETTERS, type ChangedFile, type LaneResult, type RunRecord, type StopReason } from "./types.js";

/** Most characters of one file in an entry. */
export const JUDGE_FILE_CHARS = 40_000;
/** Largest file read from a lane copy: the size results.ts still diffs as text. */
export const JUDGE_READ_MAX_BYTES = 1024 * 1024;
const PATH_CHARS = 300;
const COMMAND_CHARS = 300;
const HIDDEN = "[hidden]";
/** Starts every line of untrusted text in an entry (file contents, check output); the system prompt says so. */
export const UNTRUSTED_LINE = "│ ";

export type JudgeLetter = (typeof JUDGE_LETTERS)[number];

export interface JudgeEntry {
  readonly letter: JudgeLetter;
  readonly lane: number;
  /** The entry's text for the prompt, already redacted, scrubbed, neutralised and cut. */
  readonly text: string;
  readonly truncated: boolean;
}

export interface JudgeEvidence {
  /** In prompt order: A first. */
  readonly entries: readonly JudgeEntry[];
  /** Some entry or file was cut. */
  readonly truncated: boolean;
}

/** No outcome names money or price: a cap stop is a limit like the time or request limits (design anti-goal: cost). */
const OUTCOME: Readonly<Record<StopReason, string>> = {
  done: "finished: the agent said it was done",
  "arena-cap": "stopped at a limit of the race before finishing",
  "lane-cap": "stopped at one of its limits before finishing",
  requests: "stopped at its request limit before finishing",
  time: "stopped at its time limit before finishing",
  user: "stopped by the user before finishing",
  error: "failed: the provider returned errors",
  quota: "failed: the provider kept refusing requests (rate limits or quota)",
  stuck: "failed: the agent got stuck repeating itself",
  crashed: "failed: it could not run (an internal error, not the model's fault)",
};

/** How a lane ended, in words the judge can weigh. */
export function outcomeText(lane: Pick<LaneResult, "stopReason" | "filesTruncated">): string {
  const ended = OUTCOME[lane.stopReason];
  return lane.filesTruncated ? `${ended} (the file list is incomplete: the folder was too large to scan)` : ended;
}

/** Whether some lane added or modified a readable text file: otherwise there is nothing to judge. */
export function hasJudgeableWork(record: RunRecord): boolean {
  return (record.result?.lanes ?? []).some((lane) => lane.files.some((file) => readableKind(file) !== undefined));
}

/** How a file's content is sent: whole (added), as hunks (modified), or not at all. */
function readableKind(file: ChangedFile): "added" | "modified" | undefined {
  if (file.binary || file.change === "deleted" || deniedByName(file.path) !== undefined) return undefined;
  return file.change;
}

/** A deterministic generator from a seed's hash (xorshift32 over the first 4 bytes, mixed by the rest). */
function seededRandom(seed: string): () => number {
  const digest = createHash("sha256").update(seed).digest();
  let state = digest.readUInt32LE(0) ^ digest.readUInt32LE(4) || 0x9e3779b9;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 0x1_0000_0000;
  };
}

/**
 * The lanes in the order the judge reads them (A first): a Fisher-Yates shuffle seeded from the run id
 * and the judge model, so a re-judge with the same model sees the same letters and lane order never
 * decides who is A. Lane order is not forced away from: with two lanes that would make A always lane 2.
 */
export function judgeOrder(runId: string, judgeModel: string, lanes: readonly number[]): readonly number[] {
  const random = seededRandom(`${runId}\n${judgeModel}`);
  const order = [...lanes];
  for (let index = order.length - 1; index > 0; index -= 1) {
    const other = Math.floor(random() * (index + 1));
    const kept = order[index] ?? 0;
    order[index] = order[other] ?? 0;
    order[other] = kept;
  }
  return order;
}

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

/** Replaces every listed string (longest first, case folded) with `[hidden]`. */
export type Scrubber = (text: string) => string;

/** A model ref's id (after the provider), its last path segment, each with and without `:free`. */
function modelNames(model: string): readonly string[] {
  const id = model.slice(model.indexOf("/") + 1);
  const last = id.slice(id.lastIndexOf("/") + 1);
  return [model, id, id.replace(/:free$/u, ""), last, last.replace(/:free$/u, "")];
}

/** A name folded the way laneFolderName folds a model into a folder (no lane number). */
const folderSlug = (name: string): string => laneFolderName(1, name).replace(/^\d+-/u, "");

/**
 * Everything that would tell the judge which model wrote an entry: the lane folders (saved path, real
 * path and bare name: their name is the model's), the folder name without its lane number, and every
 * contestant's model ref, id and last segment, as written and as folded into a folder name (a check
 * that prints `basename "$PWD"` or a path cut short shows only part of the folder).
 */
export async function scrubberFor(record: RunRecord): Promise<Scrubber> {
  const lanes = record.result?.lanes ?? [];
  const reals = await Promise.all(lanes.map((lane) => realpath(lane.copyPath).catch(() => undefined)));
  const names = lanes.flatMap((lane) => {
    const plain = modelNames(lane.model);
    return [...plain, ...plain.map(folderSlug), folderSlug(laneFolderName(lane.lane, lane.model))];
  });
  const folders = lanes.flatMap((lane) => [lane.copyPath, path.basename(lane.copyPath)]);
  const paths = [...folders, ...reals.filter((real): real is string => real !== undefined)];
  const longest = (words: readonly string[]): readonly string[] => [...new Set(words.filter((word) => word.length >= 3))].sort((a, b) => b.length - a.length);
  // A folder path is long and unique: hidden wherever it appears. A model name is hidden only as a whole
  // word (no letter or digit on either side), so ordinary code that merely contains it is left alone.
  const pathWords = longest(paths).map(escapeRegExp);
  const nameWords = longest(names).map((word) => `(?<![\\p{L}\\p{N}])${escapeRegExp(word)}(?![\\p{L}\\p{N}])`);
  const parts = [...pathWords, ...nameWords];
  if (parts.length === 0) return (text) => text;
  const pattern = new RegExp(parts.join("|"), "giu");
  return (text) => text.replace(pattern, HIDDEN);
}

/**
 * Invisible format characters (zero-width spaces and joiners, soft hyphens, bidi controls, tag
 * characters) and every other default-ignorable code point; newlines and tabs stay. They would let
 * `<\u200b/entry>` or a model name with a zero-width space inside slip past the checks below.
 */
const HIDDEN_FORMAT = /[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu;
export const dropInvisible = (text: string): string => text.replace(HIDDEN_FORMAT, "");

/**
 * A `<` (or its fullwidth and small forms) that starts an entry tag, also spelled in fullwidth letters
 * or with Cyrillic and Greek look-alikes (е є ε, п η, т τ, г, у ү γ).
 */
const DELIMITER_START = /[<\uFF1C\uFE64](?=\s*[/\uFF0F]?\s*[eｅ\u0435\u0454\u03B5][nｎ\u043F\u03B7][tｔ\u0442\u03C4][rｒ\u0433][yｙ\u0443\u04AF\u03B3])/giu;

/**
 * An entry's text can neither close its own delimiter nor open a fake one: invisible characters go, then
 * `<entry`/`</entry` (and their look-alikes) lose their `<`.
 */
export function neutraliseDelimiters(text: string): string {
  return dropInvisible(text).replace(DELIMITER_START, "&lt;");
}

/**
 * At most `max` characters, the visible marker included (a budget smaller than the marker keeps the marker
 * alone), never splitting a surrogate pair.
 */
export function cutText(text: string, max: number): { readonly text: string; readonly cut: boolean } {
  if (text.length <= max) return { text, cut: false };
  const markerFor = (left: number): string => `\n[… ${left} more characters not shown]`;
  let keep = Math.max(0, max - markerFor(text.length).length);
  const code = text.charCodeAt(keep - 1);
  if (keep > 0 && code >= 0xd800 && code <= 0xdbff) keep -= 1;
  return { text: `${text.slice(0, keep)}${markerFor(text.length - keep)}`, cut: true };
}

interface Cleaners {
  readonly secrets: readonly string[];
  readonly scrub: Scrubber;
}

/**
 * Prefixes every line with UNTRUSTED_LINE (an empty line gets the bar alone). U+2028 and U+2029 are line
 * breaks to a reader that honours Unicode: they become `\n` first, so every visual line gets the bar.
 */
const markLines = (text: string): string =>
  text.replace(/[\u2028\u2029]/gu, "\n").split("\n").map((line) => (line === "" ? UNTRUSTED_LINE.trimEnd() : `${UNTRUSTED_LINE}${line}`)).join("\n");

/**
 * Multi-line untrusted text: terminal controls and invisibles out, secrets redacted (before any cut),
 * names scrubbed, delimiters neutralised, every line marked.
 */
const cleanBlock = (text: string, cleaners: Cleaners): string =>
  markLines(neutraliseDelimiters(cleaners.scrub(redactWith(dropInvisible(stripTerminal(text)), cleaners.secrets))));
/** One line of untrusted text (a path, a command). */
const cleanLine = (text: string, cleaners: Cleaners, max: number): string =>
  neutraliseDelimiters(cleaners.scrub(safeLabel(redactWith(dropInvisible(stripTerminal(text)), cleaners.secrets), max)));

/** The real folder of a lane's copy, checked against the record's own layout as the preview does. */
async function laneRoot(record: RunRecord, lane: LaneResult): Promise<string | undefined> {
  const folder = path.basename(lane.copyPath);
  if (path.dirname(lane.copyPath) !== record.copiesDir || path.basename(record.copiesDir) !== record.runId || !LANE_FOLDER_PATTERN.test(folder)) return undefined;
  const [copies, real] = await Promise.all([realpath(record.copiesDir).catch(() => undefined), realpath(lane.copyPath).catch(() => undefined)]);
  if (copies === undefined || real === undefined || real === copies || !isInsideRoot(copies, real)) return undefined;
  return real;
}

/** A modified file's saved hunks, `+`/`-`/` ` per line, with an `@@` mark where lines were skipped. */
export function hunkText(lines: readonly DiffLine[]): string {
  const out: string[] = [];
  let last: number | undefined;
  for (const line of lines) {
    if (line.kind !== "remove") {
      if (last === undefined || line.line !== last + 1) out.push(`@@ line ${line.line} @@`);
      last = line.line;
    } else if (last === undefined) {
      out.push(`@@ line ${line.line} @@`);
      last = line.line - 1;
    }
    out.push(`${line.kind === "add" ? "+" : line.kind === "remove" ? "-" : " "}${line.text}`);
  }
  return out.join("\n");
}

/** Changed lines a saved diff no longer holds: results.ts keeps only its first lines. 0 when complete. */
export function missingLines(diff: FileDiff): number {
  const shownAdded = diff.lines.filter((line) => line.kind === "add").length;
  const shownRemoved = diff.lines.filter((line) => line.kind === "remove").length;
  return Math.max(0, diff.added - shownAdded) + Math.max(0, diff.removed - shownRemoved);
}

interface CopyText {
  readonly text: string;
  readonly lines: readonly string[];
}

/**
 * A file of the lane copy read with the preview's confinement (regular file, no link, bounded, no NUL
 * byte), only while it is still the file the lane left: its sha256 must be the one the end-of-lane scan
 * saved. Without a saved hash (a run from before it was kept) the copy is never read.
 */
async function readCopy(root: string | undefined, file: ChangedFile): Promise<CopyText | undefined> {
  if (root === undefined || file.sha256 === undefined) return undefined;
  const read = await readWorkspaceRegularFile(root, file.path, { quiescent: () => true, maxBytes: JUDGE_READ_MAX_BYTES }).catch(() => undefined);
  if (read === undefined || read.bytes.includes(0)) return undefined;
  if (createHash("sha256").update(read.bytes).digest("hex") !== file.sha256) return undefined;
  const text = read.bytes.toString("utf8");
  return { text, lines: splitLines(text) };
}

interface FileContent {
  /** What follows the path in the block's header. */
  readonly label: string;
  /** Raw (uncleaned) text, or undefined when nothing could be read. */
  readonly text: string | undefined;
  /** Changed lines the text leaves out because the saved diff was cut (0: complete). */
  readonly missing: number;
}

const WHOLE_ADDED = "added, whole file";
const HUNKS = "modified, changed lines with 3 lines of context";

/**
 * An added file read whole from the copy, when it is still the file the lane left: the sha256 the scan
 * saved (readCopy), and the same lines as its saved diff. Otherwise (gone, changed, unreadable, a NUL
 * byte, not a regular file, no saved hash) the saved diff's lines, labelled as only the first ones when
 * the diff was cut.
 */
async function addedContent(root: string | undefined, file: ChangedFile, diff: FileDiff | undefined): Promise<FileContent> {
  const saved = diff?.lines.filter((line) => line.kind === "add").map((line) => line.text) ?? [];
  const copy = await readCopy(root, file);
  if (copy !== undefined && copy.lines.length === file.added && saved.every((line, index) => copy.lines[index] === line)) return { label: WHOLE_ADDED, text: copy.text, missing: 0 };
  if (diff === undefined) return { label: WHOLE_ADDED, text: undefined, missing: 0 };
  const missing = missingLines(diff);
  const label = missing === 0 ? WHOLE_ADDED : `added, only the first ${saved.length} lines as saved (the file has ${file.added})`;
  return { label, text: saved.join("\n"), missing };
}

/** Whether every line the saved diff shows of the new file (added and context) is still at its place in the copy. */
const copyMatches = (copy: CopyText, diff: FileDiff): boolean =>
  diff.lines.every((line) => line.kind === "remove" || copy.lines[line.line - 1] === line.text);

/**
 * A modified file as its saved hunks. When results.ts cut the diff, the file is read whole from the copy
 * if the copy is still the file the lane left (its saved sha256) and matches the saved lines; otherwise
 * the cut hunks, labelled as such.
 */
async function modifiedContent(root: string | undefined, file: ChangedFile, diff: FileDiff | undefined): Promise<FileContent> {
  if (diff === undefined) return { label: HUNKS, text: undefined, missing: 0 };
  const missing = missingLines(diff);
  if (missing === 0) return { label: HUNKS, text: hunkText(diff.lines), missing: 0 };
  const copy = await readCopy(root, file);
  if (copy !== undefined && copyMatches(copy, diff)) return { label: "modified, whole file as the lane left it (its saved diff was too long to show)", text: copy.text, missing: 0 };
  return { label: `${HUNKS}; the saved diff stops early: ${missing} changed lines not shown`, text: hunkText(diff.lines), missing };
}

function fileLine(file: ChangedFile, cleaners: Cleaners): string {
  const name = cleanLine(file.path, cleaners, PATH_CHARS);
  if (deniedByName(file.path) !== undefined) return `- ${name} (${file.change}; private file name: content not shown)`;
  if (file.binary) return `- ${name} (${file.change}; binary or too large: content not shown)`;
  return `- ${name} (${file.change}, +${file.added} -${file.removed})`;
}

/**
 * A check's saved output. results.ts keeps only its last CHECK_TAIL_CHARS characters, so a full-length
 * tail may start inside a line, even inside a lane folder's name that no scrub word matches whole: that
 * first, partial line is dropped.
 */
function checkOutput(tail: string): { readonly text: string; readonly cut: boolean } {
  if (tail.length < CHECK_TAIL_CHARS) return { text: tail, cut: false };
  const newline = tail.indexOf("\n");
  return { text: newline === -1 ? "" : tail.slice(newline + 1), cut: true };
}

function checkText(lane: LaneResult, cleaners: Cleaners): string | undefined {
  const check = lane.check;
  if (check === undefined) return undefined;
  const exit = check.exitCode === null ? "" : ` (exit code ${check.exitCode})`;
  const tail = checkOutput(check.outputTail);
  const body = tail.text.trim() === "" ? (tail.cut ? [] : ["(no output)"]) : [cleanBlock(tail.text, cleaners)];
  const output = [...(tail.cut ? ["[… earlier output not shown]"] : []), ...body];
  return [`Check command: ${cleanLine(check.command, cleaners, COMMAND_CHARS)}`, `Check result: ${check.status}${exit}`, "Check output (last part):", ...output].join("\n");
}

const LOCKFILES: ReadonlySet<string> = new Set([
  "package-lock.json", "npm-shrinkwrap.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock", "poetry.lock", "uv.lock",
  "Pipfile.lock", "Cargo.lock", "composer.lock", "Gemfile.lock", "go.sum",
]);
const GENERATED_FOLDERS: ReadonlySet<string> = new Set([
  "dist", "build", "out", ".next", ".nuxt", ".svelte-kit", ".output", ".venv", "venv", "vendor", "target", "coverage", "__pycache__", ".cache",
]);
const MINIFIED = /\.min\.[a-z0-9]+$|\.map$/iu;

/** A lockfile, a minified file or source map, or a file in a build, dependency or cache folder. */
export function isGeneratedPath(file: string): boolean {
  const parts = file.split("/");
  const name = parts.at(-1) ?? "";
  return LOCKFILES.has(name) || MINIFIED.test(name) || parts.slice(0, -1).some((part) => GENERATED_FOLDERS.has(part));
}

const readingRank = (lane: LaneResult, file: ChangedFile): number => (file.path === lane.preview ? 0 : isGeneratedPath(file.path) ? 2 : 1);

/** The preview page first, then the lane's own files by path, then generated ones by path. */
const readingOrder = (lane: LaneResult): readonly ChangedFile[] =>
  [...lane.files].sort((a, b) => readingRank(lane, a) - readingRank(lane, b) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

interface FileBlock {
  readonly header: string;
  /** Cleaned, marked and cut at JUDGE_FILE_CHARS. */
  readonly body: string;
  readonly cut: boolean;
  readonly generated: boolean;
}

interface LaneDraft {
  /** Outcome, file list and check. */
  readonly head: string;
  readonly files: readonly FileBlock[];
  /** Something was already left out: a cut file, a cut saved diff, a file not read. */
  readonly cut: boolean;
}

const BLOCK_GAP = "\n\n";
const NOT_READ = "(content not read: this entry is already longer than the judge can read)";
const blockFrame = (file: FileBlock): number => BLOCK_GAP.length + file.header.length + 1;
const draftLength = (draft: LaneDraft): number => draft.head.length + draft.files.reduce((sum, file) => sum + blockFrame(file) + file.body.length, 0);

/** One file's block: its content cleaned, the saved diff's cut marked, cut at JUDGE_FILE_CHARS. */
function fileBlock(file: ChangedFile, content: FileContent, cleaners: Cleaners, generated: boolean): FileBlock {
  const header = `=== ${cleanLine(file.path, cleaners, PATH_CHARS)} (${content.label}) ===`;
  if (content.text === undefined) return { header, body: "(content not available)", cut: false, generated };
  const marker = content.missing > 0 ? `\n[… the saved diff stops here: ${content.missing} more changed lines not shown]` : "";
  const body = cutText(`${cleanBlock(content.text, cleaners)}${marker}`, JUDGE_FILE_CHARS);
  return { header, body: body.text, cut: body.cut || content.missing > 0, generated };
}

/**
 * Every readable file of a lane in reading order. Once the lane's text is past `readLimit` (no entry's
 * share can be larger) the remaining files are listed with a note instead of being read.
 */
async function fileBlocks(record: RunRecord, lane: LaneResult, cleaners: Cleaners, readLimit: number): Promise<readonly FileBlock[]> {
  const root = await laneRoot(record, lane);
  const diffs = new Map((await loadLaneDiffs(record.runId, lane.lane)).map((diff) => [diff.path, diff]));
  const blocks: FileBlock[] = [];
  let length = 0;
  for (const file of readingOrder(lane)) {
    const kind = readableKind(file);
    if (kind === undefined) continue;
    // The preview page is never "generated", even in dist/ or build/: it is what the lane built.
    const generated = readingRank(lane, file) === 2;
    if (length > readLimit) {
      blocks.push({ header: `=== ${cleanLine(file.path, cleaners, PATH_CHARS)} (${kind}) ===`, body: NOT_READ, cut: true, generated });
      continue;
    }
    const diff = diffs.get(file.path);
    const content = kind === "added" ? await addedContent(root, file, diff) : await modifiedContent(root, file, diff);
    const block = fileBlock(file, content, cleaners, generated);
    length += blockFrame(block) + block.body.length;
    blocks.push(block);
  }
  return blocks;
}

/** One lane's entry before its share is known (each file already cut at JUDGE_FILE_CHARS). */
async function laneDraft(record: RunRecord, lane: LaneResult, cleaners: Cleaners, readLimit: number): Promise<LaneDraft> {
  const files = lane.files.length === 0 ? ["(no files changed)"] : lane.files.map((file) => fileLine(file, cleaners));
  const check = checkText(lane, cleaners);
  const head = [`Outcome: ${outcomeText(lane)}`, `Files changed (${lane.files.length}):`, ...files, ...(check === undefined ? [] : ["", check])].join("\n");
  const blocks = await fileBlocks(record, lane, cleaners, readLimit);
  return { head, files: blocks, cut: blocks.some((block) => block.cut) };
}

/** Each file's share of `room`: the lane's own files first (shareBudget), generated files split what is left. */
function fileShares(files: readonly FileBlock[], room: number): readonly number[] {
  const own = files.flatMap((file, index) => (file.generated ? [] : [index]));
  const generated = files.flatMap((file, index) => (file.generated ? [index] : []));
  const ownShares = shareBudget(own.map((index) => files[index]?.body.length ?? 0), room);
  const left = room - ownShares.reduce((sum, share) => sum + share, 0);
  const generatedShares = shareBudget(generated.map((index) => files[index]?.body.length ?? 0), left);
  const byIndex = new Map<number, number>([...own.map((index, at): [number, number] => [index, ownShares[at] ?? 0]), ...generated.map((index, at): [number, number] => [index, generatedShares[at] ?? 0])]);
  return files.map((_, index) => byIndex.get(index) ?? 0);
}

/** A lane's entry cut to its share: the head whole when it fits, each file cut to its own share, then the whole as a backstop. */
function fitEntry(draft: LaneDraft, share: number): { readonly text: string; readonly cut: boolean } {
  const room = Math.max(0, share - draft.head.length - draft.files.reduce((sum, file) => sum + blockFrame(file), 0));
  const shares = fileShares(draft.files, room);
  const bodies = draft.files.map((file, index) => cutText(file.body, shares[index] ?? 0));
  const text = draft.head + draft.files.map((file, index) => `${BLOCK_GAP}${file.header}\n${bodies[index]?.text ?? ""}`).join("");
  const whole = cutText(text, share);
  return { text: whole.text, cut: whole.cut || bodies.some((body) => body.cut) };
}

/**
 * Splits `total` characters among entries of these sizes: an entry smaller than its fair share keeps
 * only what it needs and the rest goes to the others.
 */
export function shareBudget(sizes: readonly number[], total: number): readonly number[] {
  const order = sizes.map((size, index) => ({ size, index })).sort((a, b) => a.size - b.size);
  const shares = sizes.map(() => 0);
  let left = Math.max(0, total);
  order.forEach(({ size, index }, position) => {
    const share = Math.min(size, Math.floor(left / (order.length - position)));
    shares[index] = share;
    left -= share;
  });
  return shares;
}

export interface EvidenceInput {
  /** A finished run (its `result` is set). */
  readonly record: RunRecord;
  readonly judgeModel: string;
  /** The gateway's secrets: redacted from every text. */
  readonly secrets: readonly string[];
  /** Characters all the entries together may take. */
  readonly entriesChars: number;
}

/** Every lane of the run as an anonymous, bounded entry, in the shuffled order. */
export async function buildJudgeEvidence(input: EvidenceInput): Promise<JudgeEvidence> {
  const lanes = input.record.result?.lanes ?? [];
  const cleaners: Cleaners = { secrets: input.secrets, scrub: await scrubberFor(input.record) };
  const order = judgeOrder(input.record.runId, input.judgeModel, lanes.map((lane) => lane.lane)).slice(0, JUDGE_LETTERS.length);
  const empty: LaneDraft = { head: "", files: [], cut: false };
  const drafts = await Promise.all(order.map(async (number) => {
    const lane = lanes.find((item) => item.lane === number);
    return lane === undefined ? empty : laneDraft(input.record, lane, cleaners, input.entriesChars);
  }));
  const shares = shareBudget(drafts.map(draftLength), input.entriesChars);
  const entries = order.map((lane, index): JudgeEntry => {
    const draft = drafts[index] ?? empty;
    const fitted = fitEntry(draft, shares[index] ?? 0);
    return { letter: JUDGE_LETTERS[index] ?? "A", lane, text: fitted.text, truncated: draft.cut || fitted.cut };
  });
  return { entries, truncated: entries.some((entry) => entry.truncated) };
}
