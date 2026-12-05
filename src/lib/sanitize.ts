import { trustAsSafeText, type SafeText } from "./safe-text.js";

/**
 * Text from the network (provider errors, model ids, a downloaded catalog) is printed to the
 * user's terminal. Control characters there could carry escape sequences that rewrite the
 * screen, change the window title or set the clipboard, so they are removed or rejected.
 */
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/g;
// eslint-disable-next-line no-control-regex
const CONTROL_EXCEPT_NEWLINE = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/;

/** Removes every C0/C1 control character (including ESC, newlines and tabs). */
export function stripControl(text: string): string {
  return text.replace(CONTROL_CHARS, "");
}

/** True when the text has no control characters at all. */
export function hasNoControl(text: string): boolean {
  return stripControl(text) === text;
}

/** True when the only control characters are plain newlines (multi-line catalog text). */
export function hasNoControlExceptNewline(text: string): boolean {
  return !CONTROL_EXCEPT_NEWLINE.test(text);
}

/** One printable line: control characters become spaces, runs of whitespace collapse. */
export function oneLine(text: string, maxChars: number): string {
  return text.replace(CONTROL_CHARS, " ").replace(/\s+/g, " ").trim().slice(0, maxChars);
}

// ---------------------------------------------------------------------------------------------
// Display sanitizers (spec §7.10). These are the only way untrusted text becomes SafeText.
// ---------------------------------------------------------------------------------------------

/**
 * An OSC/DCS/SOS/PM/APC string longer than this (in UTF-16 units) is abandoned and the text after
 * it is shown again. A string also ends at `\n` (real OSC 8/52/title payloads never hold one), so a
 * stray `ESC ]` hides at most the rest of its own line.
 */
export const MAX_ESCAPE_STRING = 4_096;

/**
 * Where the stripper is inside an escape sequence:
 * - `esc` after ESC; `escIntermediate` after ESC and 0x20–0x2F bytes (`ESC ( B`);
 * - `csi` inside the parameters of `ESC [`;
 * - `osc` inside an OSC string (ends at BEL, ST or `\n`); `string` inside DCS/SOS/PM/APC (ST or `\n`);
 * - `stringEsc` after an ESC inside a string: `\` makes ST, anything else starts a new sequence.
 * A bare 8-bit C1 introducer (U+009B, U+009D, U+0090...) is dropped as one control character, not
 * read as a sequence start: mojibake (UTF-8 read as latin1) is full of them, and the text after
 * one must stay visible.
 */
type StripMode = "text" | "esc" | "escIntermediate" | "csi" | "osc" | "string" | "stringEsc";

/**
 * The state carried between chunks of one stream. Never mutated: each call returns a new one.
 * stripTerminalChunk checks it on entry, so a hand-made state can hide text but never emit any.
 */
export interface TerminalStripState {
  readonly mode: StripMode;
  /** UTF-16 units consumed by the current OSC/DCS/SOS/PM/APC string. */
  readonly stringLength: number;
  /** A `\r` at the end of the last chunk: kept only if the next character is `\n`. */
  readonly pendingCr: boolean;
  /** A high surrogate at the end of the last chunk: kept only if a low surrogate follows. */
  readonly pendingHigh: string;
}

export const TERMINAL_STRIP_START: TerminalStripState = Object.freeze({
  mode: "text",
  stringLength: 0,
  pendingCr: false,
  pendingHigh: "",
});

export interface TerminalStripStep {
  readonly text: SafeText;
  readonly state: TerminalStripState;
}

const ESC = 0x1b;
const BEL = 0x07;
const CAN = 0x18;
const SUB = 0x1a;
const LF = 0x0a;
/** 8-bit ST still ends a 7-bit string, as terminals accept it there. */
const C1_ST = 0x9c;
const MODES: ReadonlySet<string> = new Set<StripMode>(["text", "esc", "escIntermediate", "csi", "osc", "string", "stringEsc"]);
/** ESC followed by these opens DCS (P), SOS (X), PM (^) and APC (_). */
const ESC_STRINGS = new Set(["P", "X", "^", "_"]);
/** Bidi embeddings, overrides, isolates and marks (U+061C, U+200E/F, U+202A–202E, U+2066–2069). */
const BIDI = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/;

const isHigh = (code: number): boolean => code >= 0xd800 && code <= 0xdbff;
const isLow = (code: number): boolean => code >= 0xdc00 && code <= 0xdfff;
const isControl = (code: number): boolean => code < 0x20 || (code >= 0x7f && code <= 0x9f);

/** Local, per-call cursor of the state machine; only the frozen result leaves the function. */
interface Machine {
  mode: StripMode;
  stringLength: number;
  pendingCr: boolean;
  pendingHigh: string;
  out: string;
}

/** A one-unit high surrogate from the state, or "" for anything else (a forged state included). */
function validHigh(value: unknown): string {
  return typeof value === "string" && value.length === 1 && isHigh(value.charCodeAt(0)) ? value : "";
}

/** Copies a caller-supplied state into a fresh machine, resetting any field that is out of range. */
function startMachine(state: TerminalStripState): Machine {
  const length = state.stringLength;
  return {
    mode: MODES.has(state.mode) ? state.mode : "text",
    stringLength: Number.isInteger(length) && length >= 0 ? Math.min(length, MAX_ESCAPE_STRING) : 0,
    pendingCr: state.pendingCr === true,
    pendingHigh: validHigh(state.pendingHigh),
    out: "",
  };
}

function enter(m: Machine, mode: StripMode): void {
  m.mode = mode;
  m.stringLength = 0;
}

/** A character in plain text: shown, held back (CR, high surrogate), or dropped. */
function onText(m: Machine, char: string, code: number): void {
  if (m.pendingCr) {
    m.pendingCr = false;
    if (code === 0x0a) {
      m.out += "\n";
      return;
    }
  }
  if (m.pendingHigh !== "") {
    const high = m.pendingHigh;
    m.pendingHigh = "";
    if (isLow(code)) {
      m.out += high + char;
      return;
    }
  }
  if (code === ESC) return enter(m, "esc");
  if (code === 0x0d) m.pendingCr = true;
  else if (code === 0x0a || code === 0x09) m.out += char;
  else if (isControl(code) || BIDI.test(char) || isLow(code)) return;
  else if (isHigh(code)) m.pendingHigh = char;
  else m.out += char;
}

/**
 * One character inside a sequence. Returns true when the character ended the sequence without
 * belonging to it, so it must be handled again as text.
 */
function onSequence(m: Machine, char: string, code: number): boolean {
  if (code === CAN || code === SUB) {
    enter(m, "text");
    return false;
  }
  switch (m.mode) {
    case "esc":
      return onEsc(m, char, code);
    case "escIntermediate":
      return onFinal(m, code, 0x30);
    case "csi":
      return code >= 0x20 && code <= 0x3f ? false : onFinal(m, code, 0x40);
    case "stringEsc":
      // ESC \ is ST (a final byte for onEsc); any other ESC ends the string and starts a new sequence.
      return onEsc(m, char, code);
    default:
      return onString(m, code);
  }
}

function onEsc(m: Machine, char: string, code: number): boolean {
  if (char === "[") enter(m, "csi");
  else if (char === "]") enter(m, "osc");
  else if (ESC_STRINGS.has(char)) enter(m, "string");
  else if (code === ESC) enter(m, "esc");
  else if (code >= 0x20 && code <= 0x2f) enter(m, "escIntermediate");
  else if (code >= 0x30 && code <= 0x7e) enter(m, "text");
  else {
    enter(m, "text");
    return true;
  }
  return false;
}

/** Intermediates (0x20–0x2F) continue; a final byte in [lowest, 0x7E] ends; anything else aborts. */
function onFinal(m: Machine, code: number, lowest: number): boolean {
  if (code >= 0x20 && code <= 0x2f) return false;
  if (code === ESC) {
    enter(m, "esc");
    return false;
  }
  enter(m, "text");
  return !(code >= lowest && code <= 0x7e);
}

function onString(m: Machine, code: number): boolean {
  if (code === C1_ST || (code === BEL && m.mode === "osc")) enter(m, "text");
  else if (code === ESC) m.mode = "stringEsc";
  else if (code === LF || m.stringLength >= MAX_ESCAPE_STRING) {
    enter(m, "text");
    return true;
  } else m.stringLength += 1;
  return false;
}

/**
 * Strips one chunk of a stream (spec §7.5, §7.10). Escape sequences split across chunks, a CRLF
 * split between chunks and a surrogate pair split between chunks are all handled by the state.
 * Pass the returned state to the next call; drop it at the end of the stream (anything pending
 * then was an unfinished sequence, a lone `\r` or a lone surrogate, all of which are removed).
 */
export function stripTerminalChunk(state: TerminalStripState, chunk: string): TerminalStripStep {
  const m = startMachine(state);
  let index = 0;
  while (index < chunk.length) {
    const char = chunk.charAt(index);
    const code = chunk.charCodeAt(index);
    if (m.mode === "text") onText(m, char, code);
    else if (onSequence(m, char, code)) continue;
    index += 1;
  }
  const { mode, stringLength, pendingCr, pendingHigh } = m;
  return { text: trustAsSafeText(m.out), state: Object.freeze({ mode, stringLength, pendingCr, pendingHigh }) };
}

/**
 * Multi-line untrusted text for the screen: model text, tool and `!cmd` output, AGENTS.md
 * previews, replayed sessions. Removes whole 7-bit CSI/OSC/DCS/SOS/PM/APC/ESC sequences (a string
 * sequence ends at the end of its line at the latest), then every C0/C1 control (8-bit
 * introducers included) except `\n` and `\t`, DEL, a lone `\r` (CRLF becomes `\n`), bidi
 * controls and lone surrogates. Everything else, emoji and joiners included, is unchanged.
 */
export function stripTerminal(text: string): SafeText {
  return stripTerminalChunk(TERMINAL_STRIP_START, text).text;
}

export interface TerminalStripper {
  /** The safe part of this chunk; partial sequences, a trailing `\r` or high surrogate wait. */
  push(chunk: string): SafeText;
  /** Ends the stream: drops whatever is pending. The stripper can be reused afterwards. */
  end(): SafeText;
}

/** A push/end wrapper over stripTerminalChunk, for one stream of text. */
export function createTerminalStripper(): TerminalStripper {
  let state = TERMINAL_STRIP_START;
  return {
    push(chunk) {
      const step = stripTerminalChunk(state, chunk);
      state = step.state;
      return step.text;
    },
    end() {
      state = TERMINAL_STRIP_START;
      return trustAsSafeText("");
    },
  };
}

const ELLIPSIS = "…";
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** Number of code points in the text, counting no further than `limit + 1`. */
function countCodePoints(text: string, limit: number): number {
  const points = text[Symbol.iterator]();
  let count = 0;
  while (count <= limit && points.next().done !== true) count += 1;
  return count;
}

/**
 * At most `max` code points, the ellipsis included. Cuts between user-perceived characters, so an
 * emoji or an accented letter stays whole; one cluster longer than the budget on its own (a letter
 * with thousands of combining marks) is cut by code point, never inside a surrogate pair.
 */
function truncateLabel(text: string, max: number): string {
  if (countCodePoints(text, max) <= max) return text;
  if (max === 0) return "";
  const budget = max - 1;
  let kept = "";
  let used = 0;
  for (const { segment } of graphemes.segment(text)) {
    const size = countCodePoints(segment, budget);
    if (used + size > budget) {
      if (used === 0) kept = [...segment].slice(0, budget).join("");
      break;
    }
    kept += segment;
    used += size;
  }
  return kept + ELLIPSIS;
}

/** `max` as a whole code-point count: +Infinity means no limit; NaN, -Infinity and anything below 1 give 0. */
function labelLimit(max: number): number {
  if (max === Number.POSITIVE_INFINITY) return max;
  return Number.isFinite(max) ? Math.max(0, Math.floor(max)) : 0;
}

/**
 * One bounded line of untrusted text: provider and model names, repo file paths, catalog text,
 * error snippets. stripTerminal first, then all whitespace (newlines and tabs included) collapses
 * to single spaces, then it is cut to at most `max` code points, "…" included. `max` of +Infinity
 * keeps the whole line; NaN, 0 and negative limits give "".
 */
export function safeLabel(text: string, max: number): SafeText {
  const limit = labelLimit(max);
  const line = stripTerminal(text).replace(/\s+/gu, " ").trim();
  return trustAsSafeText(truncateLabel(line, limit));
}

/**
 * Everything revealInvisible shows as a code point: every control (Cc: C0 with newline and tab,
 * so a command hides nothing, DEL and C1), every format character (Cf: bidi controls, zero-width
 * characters, U+FEFF, soft hyphen, invisible operators, tag characters), lone surrogates (Cs),
 * line and paragraph separators (U+2028/2029), and every other default-ignorable code point
 * (Hangul fillers, variation selectors, U+034F...). This is wider than the §7.4 list on purpose:
 * T5 forbids any hidden tail, and tag characters can spell a whole invisible command.
 */
const INVISIBLE = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u;
const INVISIBLE_ALL = new RegExp(INVISIBLE.source, "gu");

/**
 * Permission prompts (spec §7.4): the command, target path and the model's "why" are shown with
 * every invisible or control character spelled out as `⟨U+202E⟩`, so nothing can be hidden or
 * overwritten. Use hasInvisible to decide whether the box turns red and loses its session grant.
 */
export function revealInvisible(text: string): SafeText {
  const shown = text.replace(INVISIBLE_ALL, (char) => {
    const code = char.codePointAt(0) ?? 0;
    return `⟨U+${code.toString(16).toUpperCase().padStart(4, "0")}⟩`;
  });
  return trustAsSafeText(shown);
}

/** True when revealInvisible would change the text. */
export function hasInvisible(text: string): boolean {
  return INVISIBLE.test(text);
}
