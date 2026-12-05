/**
 * `edit_file` matching (spec §4.3): str_replace semantics with a three-stage cascade that stops at the
 * first stage that finds a match.
 *   1. exact;
 *   2. normalized: NFC, curly quotes, dashes and no-break spaces mapped to ASCII;
 *   3. as 2, with trailing whitespace ignored on every line.
 * No edit-distance fuzzy matching. Stages 2 and 3 search a "view" of the file that remembers, for each
 * of its characters, the span of the original text it came from, so a match is replaced in the
 * original text and everything around it keeps its exact bytes.
 *
 * edit-file.ts searches the redacted view of the file's LF view (§4.6 secret lines: the text read_file
 * shows, never the raw bytes), so a guess at a hidden secret never matches and every answer here,
 * "Closest lines" and "already applied" included, is computed from text the model has already seen.
 * `findEdit` gives the spans; edit-file.ts maps them back to the raw text and replaces them there.
 */
import { READ_MAX_LINE_CHARS, cutLine } from "./truncate.js";

export type MatchStage = "exact" | "normalized" | "trailing-whitespace";

export interface EditRequest {
  readonly oldString: string;
  readonly newString: string;
  readonly replaceAll: boolean;
}

/** A stretch [start, end) of a text. */
export interface TextRange {
  readonly start: number;
  readonly end: number;
}

export type EditFind =
  | {
      readonly ok: true;
      /** Sorted, disjoint occurrences of old_string in the searched text (one unless replace_all). */
      readonly spans: readonly TextRange[];
      /** What replaces each span (new_string, with its `N: ` prefixes stripped when old_string's were). */
      readonly newString: string;
      readonly stage: MatchStage;
      /** The `N: ` prefixes were stripped from old_string before it matched. */
      readonly prefixStripped: boolean;
    }
  | { readonly ok: false; readonly message: string };

/** Maximum line numbers listed for an ambiguous old_string, and lines shown around the closest candidate. */
export const MAX_LISTED_MATCHES = 5;
export const CLOSEST_LINES = 12;

export const EMPTY_OLD_STRING = "old_string is empty: use write_file to create a file or replace a whole file.";
export const SAME_STRINGS = "old_string and new_string are the same; there is nothing to change.";
export const ALREADY_APPLIED = "new_string is already in the file: this edit may already be applied.";

interface View {
  readonly text: string;
  /** For view character i, the original span [starts[i], ends[i]). */
  readonly starts: readonly number[];
  readonly ends: readonly number[];
}

const SINGLE_QUOTES = /[\u2018\u2019\u201a\u201b\u2032]/g;
const DOUBLE_QUOTES = /[\u201c\u201d\u201e\u201f\u2033]/g;
const DASHES = /[\u2010\u2011\u2012\u2013\u2014\u2015\u2212]/g;
const SPACES = /[\u00a0\u2007\u202f]/g;
/** A base character with its combining marks (NFC composes within one such run). */
const MARKED_CHAR = /\P{M}\p{M}*|\p{M}+/gsu;

const asciiPunctuation = (text: string): string =>
  text.replace(SINGLE_QUOTES, "'").replace(DOUBLE_QUOTES, '"').replace(DASHES, "-").replace(SPACES, " ");

function normalizedView(text: string): View {
  const starts: number[] = [];
  const ends: number[] = [];
  let out = "";
  for (const match of text.matchAll(MARKED_CHAR)) {
    const piece = asciiPunctuation(match[0].normalize("NFC"));
    for (let i = 0; i < piece.length; i += 1) {
      starts.push(match.index);
      ends.push(match.index + match[0].length);
    }
    out += piece;
  }
  return { text: out, starts, ends };
}

/** Drops spaces and tabs before each newline and at the end, keeping the span map. */
function withoutTrailingSpace(view: View): View {
  const keep: number[] = [];
  const text = view.text;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (char !== " " && char !== "\t") {
      keep.push(i);
      continue;
    }
    let j = i;
    while (j < text.length && (text[j] === " " || text[j] === "\t")) j += 1;
    if (j < text.length && text[j] !== "\n") for (let k = i; k < j; k += 1) keep.push(k);
    i = j - 1;
  }
  return {
    text: keep.map((i) => text[i]).join(""),
    starts: keep.map((i) => view.starts[i] ?? 0),
    ends: keep.map((i) => view.ends[i] ?? 0),
  };
}

/** The text itself: empty maps mean "same index" (findSpans falls back to the view index). */
const identityView = (text: string): View => ({ text, starts: [], ends: [] });

/** Non-overlapping occurrences of `needle` in the view, as sorted, disjoint spans of the original text. */
function findSpans(view: View, needle: string): TextRange[] {
  const spans: TextRange[] = [];
  if (needle === "") return spans;
  for (let at = view.text.indexOf(needle); at !== -1; at = view.text.indexOf(needle, at + needle.length)) {
    const start = view.starts[at] ?? at;
    const end = view.ends[at + needle.length - 1] ?? at + needle.length;
    const previous = spans[spans.length - 1];
    if (previous === undefined || start >= previous.end) spans.push({ start, end });
  }
  return spans;
}

const lineAt = (text: string, index: number): number => {
  let line = 1;
  for (let i = text.indexOf("\n"); i !== -1 && i < index; i = text.indexOf("\n", i + 1)) line += 1;
  return line;
};

interface StageSearch {
  readonly stage: MatchStage;
  readonly spans: readonly TextRange[];
}

function search(text: string, oldString: string): StageSearch | undefined {
  const exact = findSpans(identityView(text), oldString);
  if (exact.length > 0) return { stage: "exact", spans: exact };
  const normalized = normalizedView(text);
  const needle = normalizedView(oldString).text;
  const loose = findSpans(normalized, needle);
  if (loose.length > 0) return { stage: "normalized", spans: loose };
  const trimmedNeedle = withoutTrailingSpace(normalizedView(oldString)).text;
  const trimmed = findSpans(withoutTrailingSpace(normalized), trimmedNeedle);
  return trimmed.length > 0 ? { stage: "trailing-whitespace", spans: trimmed } : undefined;
}

export interface Replaced {
  readonly text: string;
  /** 1-based lines of the changed region in the new text (first replacement start to last replacement end). */
  readonly firstLine: number;
  readonly lastLine: number;
}

/** `text` with each span (sorted, disjoint) replaced by `replacement`. */
export function replaceSpans(text: string, spans: readonly TextRange[], replacement: string): Replaced {
  let out = "";
  let cursor = 0;
  let first = 0;
  let last = 0;
  spans.forEach(({ start, end }, i) => {
    out += text.slice(cursor, start);
    if (i === 0) first = out.length;
    out += replacement;
    last = out.length;
    cursor = end;
  });
  const result = out + text.slice(cursor);
  return { text: result, firstLine: lineAt(result, first), lastLine: lineAt(result, Math.max(first, last - 1)) };
}

const PREFIX = /^\s*\d+: /;
const allPrefixed = (text: string): boolean => text.split("\n").every((line) => PREFIX.test(line));
const stripPrefixes = (text: string): string => text.split("\n").map((line) => line.replace(PREFIX, "")).join("\n");

function ambiguous(text: string, spans: readonly TextRange[]): string {
  const lines = spans.slice(0, MAX_LISTED_MATCHES).map(({ start }) => lineAt(text, start));
  const more = spans.length > MAX_LISTED_MATCHES ? ", …" : "";
  return `old_string matches ${spans.length} places (lines ${lines.join(", ")}${more}). Include more surrounding lines so it matches once, or set replace_all to true.`;
}

/** The LF view split into lines, with no empty line after a final newline. */
export const plainLines = (text: string): readonly string[] => (text.endsWith("\n") ? text.slice(0, -1) : text).split("\n");

/**
 * Up to CLOSEST_LINES numbered lines (each cut to 500 characters) around the window that shares the
 * most lines with old_string. `fileLines` are the file's lines as they may be shown (redacted).
 */
export function closestLines(fileLines: readonly string[], oldString: string): string | undefined {
  const wanted = new Set(oldString.split("\n").map((line) => line.trim()).filter((line) => line.length > 0));
  if (wanted.size === 0 || fileLines.length === 0) return undefined;
  const size = Math.max(1, oldString.split("\n").length);
  const hit = fileLines.map((line) => (wanted.has(line.trim()) ? 1 : 0));
  let score = hit.slice(0, size).reduce((sum: number, value) => sum + value, 0);
  let best = { start: 0, score };
  for (let start = 1; start + size <= fileLines.length; start += 1) {
    score += (hit[start + size - 1] ?? 0) - (hit[start - 1] ?? 0);
    if (score > best.score) best = { start, score };
  }
  if (best.score === 0) return undefined;
  const from = Math.max(0, best.start - Math.floor((CLOSEST_LINES - Math.min(size, CLOSEST_LINES)) / 2));
  return fileLines
    .slice(from, from + CLOSEST_LINES)
    .map((line, i) => `${from + i + 1}: ${cutLine(line, READ_MAX_LINE_CHARS)}`)
    .join("\n");
}

/** The answer to a miss, from the searched text alone (edit-file.ts gives it the redacted view). */
function missMessage(text: string, request: EditRequest): string {
  if (request.newString !== "" && (text.includes(request.newString) || normalizedView(text).text.includes(normalizedView(request.newString).text))) {
    return ALREADY_APPLIED;
  }
  const closest = closestLines(plainLines(text), request.oldString);
  const head = "old_string was not found in the file.";
  return closest === undefined ? `${head} Read the file again and copy the text exactly.` : `${head} Closest lines in the file:\n${closest}`;
}

interface Attempt {
  readonly oldString: string;
  readonly newString: string;
  readonly replaceAll: boolean;
  readonly prefixStripped: boolean;
}

function attempt(text: string, { oldString, newString, replaceAll, prefixStripped }: Attempt): EditFind | undefined {
  const found = search(text, oldString);
  if (found === undefined) return undefined;
  if (found.spans.length > 1 && !replaceAll) return { ok: false, message: ambiguous(text, found.spans) };
  const spans = replaceAll ? found.spans : found.spans.slice(0, 1);
  return { ok: true, spans, newString, stage: found.stage, prefixStripped };
}

/** Finds where one edit applies in `text` (edit-file.ts passes the redacted LF view of the file). */
export function findEdit(text: string, request: EditRequest): EditFind {
  if (request.oldString === "") return { ok: false, message: EMPTY_OLD_STRING };
  if (request.oldString === request.newString) return { ok: false, message: SAME_STRINGS };
  const direct = attempt(text, { ...request, prefixStripped: false });
  if (direct !== undefined) return direct;
  if (allPrefixed(request.oldString)) {
    const newString = allPrefixed(request.newString) ? stripPrefixes(request.newString) : request.newString;
    const retried = attempt(text, { oldString: stripPrefixes(request.oldString), newString, replaceAll: request.replaceAll, prefixStripped: true });
    if (retried !== undefined) return retried;
  }
  return { ok: false, message: missMessage(text, request) };
}
