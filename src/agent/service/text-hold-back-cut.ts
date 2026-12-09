/**
 * Where TextHoldBack may cut its window and how far it may release (S2-R3-05, PENDIENTE "S2 automated
 * security finding"). Both are allow-lists, never deny-lists of characters:
 *  - a window cut sits right after a `\n`, where stripTerminalChunk over the head ends in its start state
 *    (no open escape string or sequence, no pending CR or surrogate), and outside any `-----BEGIN` header
 *    or private-key block open in the stripped head;
 *  - a release stops before a key-character run or a `-----BEGIN` header that the next delta could still
 *    extend, so text that already left is never part of a match decided later.
 * Pure; linear in the text it is given.
 */
import { stripTerminalChunk, TERMINAL_STRIP_START, type TerminalStripState } from "../../lib/sanitize.js";

/** Characters every pattern secret is made of (secret-set.ts SECRET_PATTERNS, GLUED_SK_PATTERN). */
const KEY_CHAR = /[A-Za-z0-9_-]/u;
const BEGIN = "-----BEGIN";
/** A BEGIN header the next characters could still turn into a private-key header. */
const HEADER_OPEN = /^-----BEGIN(?: [A-Z0-9 ]*(?:PRIVATE KEY-{0,4})?)?$/u;
/** The private-key rule of SECRET_PATTERNS: a match that ends without END is open to the end of the text. */
const PRIVATE_BLOCK = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/gu;
const PRIVATE_END = /-----END [A-Z0-9 ]*PRIVATE KEY-----$/u;

const isStart = (state: TerminalStripState): boolean =>
  state.mode === TERMINAL_STRIP_START.mode && state.stringLength === 0 && !state.pendingCr && state.pendingHigh === "";

/** Start of an unfinished BEGIN header at the end of `text`, or -1. */
function openHeaderAt(text: string): number {
  const at = text.lastIndexOf(BEGIN);
  return at >= 0 && HEADER_OPEN.test(text.slice(at)) ? at : -1;
}

/**
 * How much of `pending` (the redaction of the window) may leave, at most `end`: never into a key-character
 * run that crosses `end`, nor past the start of an unfinished BEGIN header.
 */
export function releaseEnd(pending: string, end: number): number {
  let limit = end;
  const header = openHeaderAt(pending);
  if (header >= 0) limit = Math.min(limit, header);
  if (limit > 0 && limit < pending.length && KEY_CHAR.test(pending.charAt(limit - 1)) && KEY_CHAR.test(pending.charAt(limit))) {
    while (limit > 0 && KEY_CHAR.test(pending.charAt(limit - 1))) limit -= 1;
  }
  return limit;
}

/** Spans [from, to) of the stripped text inside which no cut may fall (open blocks run to Infinity). */
function blockedSpans(stripped: string): readonly (readonly [number, number])[] {
  const spans = [...stripped.matchAll(PRIVATE_BLOCK)].map((match): readonly [number, number] => {
    const from = match.index;
    return PRIVATE_END.test(match[0]) ? [from, from + match[0].length] : [from, Number.POSITIVE_INFINITY];
  });
  const header = openHeaderAt(stripped);
  return header >= 0 ? [...spans, [header, Number.POSITIVE_INFINITY]] : spans;
}

/**
 * The last raw index (exclusive) at or before `limit` where the window may be cut, or 0 for none: right
 * after a `\n`, in the strip machine's start state, outside every blocked span of the stripped head.
 */
export function findCut(raw: string, limit: number): number {
  const candidates: { readonly raw: number; readonly stripped: number }[] = [];
  let state = TERMINAL_STRIP_START;
  let stripped = "";
  let from = 0;
  for (let at = raw.indexOf("\n"); at >= 0 && at < limit; at = raw.indexOf("\n", at + 1)) {
    const step = stripTerminalChunk(state, raw.slice(from, at + 1));
    state = step.state;
    stripped += step.text;
    from = at + 1;
    if (isStart(state) && stripped.endsWith("\n")) candidates.push({ raw: at + 1, stripped: stripped.length });
  }
  const spans = blockedSpans(stripped);
  for (let index = candidates.length - 1; index >= 0; index -= 1) {
    const candidate = candidates[index];
    if (candidate === undefined) continue;
    if (!spans.some(([start, end]) => candidate.stripped > start && candidate.stripped < end)) return candidate.raw;
  }
  return 0;
}
