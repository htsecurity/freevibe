import type { Redactor } from "../types.js";
import { redactText } from "./event-redact.js";
import { findCut, releaseEnd } from "./text-hold-back-cut.js";

/**
 * Streamed answer text for the wire (web spec §1.2 event-pipeline.ts, SC-13, T-RED-1). A secret can
 * arrive split across deltas, so the last `max(100, longestSecret)` characters of a step are held until
 * the step ends (`answer`, `tool-start`, `turn-end`, `error`: the caller flushes). The unreleased tail of
 * the step is redacted as a whole, then cut, so a secret straddling the cut is replaced before any of it
 * is released. Only text that is a stable prefix of the redacted tail is released; if a later delta
 * changes an earlier part of the redaction (a pattern secret longer than the hold), releasing stops until
 * the flush, which sends the redacted rest.
 *
 * Bounded window (S2-R1-04): released text is dropped from the window once a cut before it is proven
 * neutral: the window's head and tail, redacted apart, give exactly the redaction of the whole window, and
 * the redacted tail after the cut is at least the hold long (measured after escapes are stripped). A secret
 * crossing the cut would then need more than the hold after it, which no literal secret has, and a pattern
 * secret already long enough to match would make the two redactions differ. So each pass redacts a few
 * kilobytes, not the whole step, and the output stays the redaction of the whole step.
 *
 * Cuts and releases are allow-listed (S2-R3-05, text-hold-back-cut.ts): a cut sits right after a `\n` in
 * the strip machine's start state and outside any open BEGIN header or private-key block; a release stops
 * before a key-character run or BEGIN header the next delta could still extend. So what left is always a
 * prefix of the whole step's redaction. When no cut can be proven (no line break, an open private-key
 * block, one long key-character run), the window grows; the next pass then waits until it has grown by a
 * quarter, so the work stays linear. That only delays releasing, which is always safe.
 */

/** The smallest hold, in characters (pattern secrets such as sk-… have no fixed length). */
export const MIN_HOLD_BACK = 100;
/** Re-redact the window only after this many new characters, so short deltas share a pass. */
export const RELEASE_STEP_CHARS = 64;
/** Released text kept in the window before a cut is tried; a cut costs two extra redactions of the window. */
const COMMIT_MIN_CHARS = 4_096;
/** Slack for redaction markers longer than the short secrets they replace. */
const CUT_SLACK = 64;
/** A window this many times the commit size means cuts are failing: passes back off geometrically. */
const BACKOFF_WINDOW = 2 * COMMIT_MIN_CHARS;
/** While backing off, the next pass waits for the window to grow by 1/BACKOFF_GROWTH. */
const BACKOFF_GROWTH = 4;

export interface TextHoldBack {
  /** Adds a delta; returns the text that is now safe to send ("" when nothing is). */
  push(delta: string): string;
  /** Ends the step: returns the redacted rest and starts a new step. */
  flush(): string;
}

type HoldRedactor = Pick<Redactor, "redact" | "longestSecret">;

/** Cuts before a lone high surrogate, so a released piece never ends inside a pair. */
function safeEnd(text: string, end: number): number {
  const code = text.charCodeAt(end - 1);
  return end > 0 && code >= 0xd800 && code <= 0xdbff ? end - 1 : end;
}

function commonPrefix(a: string, b: string): number {
  let index = 0;
  while (index < a.length && index < b.length && a.charCodeAt(index) === b.charCodeAt(index)) index += 1;
  return index;
}

/** The window after dropping released text before a neutral cut (see the module comment); unchanged when none is proven. */
interface Window {
  readonly raw: string;
  readonly released: string;
}

function dropReleased(window: Window, pending: string, redactor: HoldRedactor): Window {
  const { raw, released } = window;
  if (released.length < COMMIT_MIN_CHARS) return window;
  const limit = raw.length - (pending.length - released.length) - CUT_SLACK;
  if (limit <= 0) return window;
  const cut = findCut(raw, limit);
  if (cut <= 0) return window;
  const head = redactText(raw.slice(0, cut), redactor);
  // The stripped head must still end in the line break the cut follows (S2-R2-03, S2-R3-05).
  if (!released.startsWith(head) || !head.endsWith("\n")) return window;
  const tail = raw.slice(cut);
  if (redactText(tail, redactor) !== pending.slice(head.length)) return window;
  return { raw: tail, released: released.slice(head.length) };
}

export function createTextHoldBack(redactor: HoldRedactor): TextHoldBack {
  let window: Window = { raw: "", released: "" };
  let pendingChars = 0;
  let nextPass = RELEASE_STEP_CHARS;
  let hold: number | undefined;
  let stalled = false;
  return {
    push(delta) {
      if (delta === "") return "";
      // longestSecret may touch the file system (.env* checks): read it once per step.
      hold ??= Math.max(MIN_HOLD_BACK, redactor.longestSecret);
      window = { ...window, raw: window.raw + delta };
      pendingChars += delta.length;
      if (stalled || pendingChars < nextPass) return "";
      pendingChars = 0;
      const pending = redactText(window.raw, redactor);
      const end = safeEnd(pending, releaseEnd(pending, pending.length - hold));
      nextPass = window.raw.length > BACKOFF_WINDOW + hold ? Math.max(RELEASE_STEP_CHARS, Math.floor(window.raw.length / BACKOFF_GROWTH)) : RELEASE_STEP_CHARS;
      if (end <= window.released.length) return "";
      if (!pending.startsWith(window.released)) {
        stalled = true;
        return "";
      }
      const out = pending.slice(window.released.length, end);
      window = dropReleased({ raw: window.raw, released: pending.slice(0, end) }, pending, redactor);
      return out;
    },
    flush() {
      const pending = window.raw === "" ? "" : redactText(window.raw, redactor);
      const out = pending.slice(commonPrefix(pending, window.released));
      window = { raw: "", released: "" };
      pendingChars = 0;
      nextPass = RELEASE_STEP_CHARS;
      hold = undefined;
      stalled = false;
      return out;
    },
  };
}
