/**
 * Myers line diff (spec §2.6, §7.4, §7.5). In-house (§3): the permission prompt, the tool card and
 * `/diff` all show hunks computed from the exact text that will be written.
 *
 * Equal prefixes and suffixes are trimmed first. The middle runs the O(ND) greedy algorithm, keeping
 * only the [−d−1, d+1] window of V per step (memory ~D²); past MAX_EDIT_DISTANCE edits it gives up and
 * reports the middle as one removal plus one addition, which is still a correct diff.
 */
import type { DiffLine, FileDiff } from "./types.js";

export type DiffOp =
  | { readonly kind: "equal"; readonly text: string }
  | { readonly kind: "delete"; readonly text: string }
  | { readonly kind: "insert"; readonly text: string };

/** Beyond this many inserted plus deleted lines the middle is not aligned (bounds time and memory). */
export const MAX_EDIT_DISTANCE = 2_000;
/** Lines of context around each change (§7.4). */
export const DIFF_CONTEXT = 3;

/** One window of V per step: index `k + d + 1` holds the furthest x on diagonal k. */
function forwardTrace(a: readonly string[], b: readonly string[], maxD: number): Int32Array[] | undefined {
  const n = a.length;
  const m = b.length;
  let v = new Int32Array(3); // d = 0 window: k ∈ [−1, 1], v[k = 1] = 0
  const trace: Int32Array[] = [];
  for (let d = 0; d <= Math.min(n + m, maxD); d += 1) {
    trace.push(v);
    const next = new Int32Array(2 * d + 5);
    const at = (k: number): number => v[k + d + 1] ?? 0;
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && at(k - 1) < at(k + 1)) ? at(k + 1) : at(k - 1) + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x += 1;
        y += 1;
      }
      next[k + d + 2] = x;
      if (x >= n && y >= m) return trace;
    }
    v = next;
  }
  return undefined;
}

function backtrack(a: readonly string[], b: readonly string[], trace: readonly Int32Array[]): DiffOp[] {
  const reversed: DiffOp[] = [];
  let x = a.length;
  let y = b.length;
  for (let d = trace.length - 1; d >= 0; d -= 1) {
    const v = trace[d] ?? new Int32Array(0);
    const at = (k: number): number => v[k + d + 1] ?? 0;
    const k = x - y;
    const prevK = k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1;
    const prevX = at(prevK);
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      reversed.push({ kind: "equal", text: a[x - 1] ?? "" });
      x -= 1;
      y -= 1;
    }
    if (d > 0 && x === prevX) reversed.push({ kind: "insert", text: b[y - 1] ?? "" });
    else if (d > 0) reversed.push({ kind: "delete", text: a[x - 1] ?? "" });
    x = prevX;
    y = prevY;
  }
  return reversed.reverse();
}

function middleOps(a: readonly string[], b: readonly string[], maxD: number): DiffOp[] {
  const trace = forwardTrace(a, b, maxD);
  if (trace !== undefined) return backtrack(a, b, trace);
  return [...a.map((text): DiffOp => ({ kind: "delete", text })), ...b.map((text): DiffOp => ({ kind: "insert", text }))];
}

/** The edit script turning `a` into `b`, line by line. */
export function diffLines(a: readonly string[], b: readonly string[], maxD: number = MAX_EDIT_DISTANCE): DiffOp[] {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1;
    endB -= 1;
  }
  const equal = (lines: readonly string[]): DiffOp[] => lines.map((text) => ({ kind: "equal", text }));
  return [...equal(a.slice(0, start)), ...middleOps(a.slice(start, endA), b.slice(start, endB), maxD), ...equal(a.slice(endA))];
}

/** Replays an edit script on `a` (equal and delete lines are checked against it). Throws on a mismatch. */
export function applyOps(a: readonly string[], ops: readonly DiffOp[]): string[] {
  const out: string[] = [];
  let i = 0;
  for (const op of ops) {
    if (op.kind === "insert") {
      out.push(op.text);
      continue;
    }
    if (a[i] !== op.text) throw new Error(`diff does not apply at line ${i + 1}`);
    if (op.kind === "equal") out.push(op.text);
    i += 1;
  }
  if (i !== a.length) throw new Error("diff does not cover the whole input");
  return out;
}

/** Display lines: `\n`-separated, a trailing `\r` dropped, no empty line after a final newline. */
export function splitLines(text: string): string[] {
  if (text === "") return [];
  const lines = text.split("\n").map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/** Shown in place of a `\r` when line endings are part of the change. */
export const CR_MARK = "\u240d";

/** Every line with its ending visible: a `\r` becomes ␍ and the empty line after a final newline is kept. */
function linesWithEndings(text: string): string[] {
  if (text === "") return [];
  return text.split("\n").map((line) => (line.endsWith("\r") ? `${line.slice(0, -1)}${CR_MARK}` : line));
}

const endingsOf = (text: string): string => `${text.includes("\r\n")}/${text.endsWith("\n")}`;
const sameLines = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((line, i) => line === b[i]);

/**
 * The lines both sides are compared on (T5: the diff shows every byte change). Normally `splitLines`.
 * When the line endings or the final newline change, or the texts differ in nothing `splitLines` keeps,
 * the lines keep their endings visible, so an LF→CRLF rewrite or a dropped final newline is never an
 * empty diff.
 */
export function diffViewLines(before: string | undefined, after: string): { readonly before: string[]; readonly after: string[] } {
  const plain = { before: splitLines(before ?? ""), after: splitLines(after) };
  if (before === undefined || before === after) return plain;
  if (endingsOf(before) !== endingsOf(after) || sameLines(plain.before, plain.after)) {
    return { before: linesWithEndings(before), after: linesWithEndings(after) };
  }
  return plain;
}

interface Numbered {
  readonly op: DiffOp;
  readonly oldLine: number;
  readonly newLine: number;
}

function numbered(ops: readonly DiffOp[]): Numbered[] {
  let oldLine = 0;
  let newLine = 0;
  return ops.map((op) => {
    if (op.kind !== "insert") oldLine += 1;
    if (op.kind !== "delete") newLine += 1;
    return { op, oldLine, newLine };
  });
}

/** Indexes of the entries shown: every change plus `context` lines around it. */
function shownIndexes(entries: readonly Numbered[], context: number): ReadonlySet<number> {
  const shown = new Set<number>();
  entries.forEach((entry, i) => {
    if (entry.op.kind === "equal") return;
    for (let j = Math.max(0, i - context); j <= Math.min(entries.length - 1, i + context); j += 1) shown.add(j);
  });
  return shown;
}

function toDiffLine(entry: Numbered): DiffLine {
  const kind = entry.op.kind === "equal" ? "context" : entry.op.kind === "insert" ? "add" : "remove";
  return { kind, line: kind === "remove" ? entry.oldLine : entry.newLine, text: entry.op.text };
}

/** Unified hunks (context 3) between the file's current text (undefined for a new file) and the text to write. */
export function buildFileDiff(path: string, before: string | undefined, after: string, context: number = DIFF_CONTEXT): FileDiff {
  const view = diffViewLines(before, after);
  const ops = diffLines(view.before, view.after);
  const entries = numbered(ops);
  const shown = shownIndexes(entries, context);
  return {
    path,
    added: ops.filter((op) => op.kind === "insert").length,
    removed: ops.filter((op) => op.kind === "delete").length,
    isNewFile: before === undefined,
    lines: entries.flatMap((entry, i) => (shown.has(i) ? [toDiffLine(entry)] : [])),
  };
}

/**
 * Applies a FileDiff's hunks to the old lines and returns the new lines. Context and removed lines
 * are checked against the old text, so a diff that does not belong to it throws.
 */
export function applyFileDiff(oldLines: readonly string[], lines: readonly DiffLine[]): string[] {
  const out: string[] = [];
  let next = 0; // next old line index to copy
  let delta = 0; // new line number − old line number so far
  const copyUntil = (oldIndex: number): void => {
    if (oldIndex < next || oldIndex > oldLines.length) throw new Error("hunks out of order");
    out.push(...oldLines.slice(next, oldIndex));
    next = oldIndex;
  };
  for (const line of lines) {
    const oldNumber = line.kind === "remove" ? line.line : line.line - delta;
    if (line.kind === "add") {
      copyUntil(line.line - 1 - delta);
      out.push(line.text);
      delta += 1;
      continue;
    }
    copyUntil(oldNumber - 1);
    if (oldLines[next] !== line.text) throw new Error(`hunk does not match old line ${oldNumber}`);
    if (line.kind === "context") out.push(line.text);
    else delta -= 1;
    next += 1;
  }
  return [...out, ...oldLines.slice(next)];
}
