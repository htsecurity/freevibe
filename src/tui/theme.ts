import { trustAsSafeText, type SafeText } from "../lib/safe-text.js";
import { ASCII_GLYPHS, HALF_BLOCK_LOWER, HALF_BLOCK_UPPER, SPINNER_ASCII, SPINNER_UNICODE, UNICODE_GLYPHS, useAsciiGlyphs, type GlyphName } from "./glyphs.js";
import { escapeLength } from "./width.js";

/**
 * Colours, glyphs and the few safe-text operations the rich engine needs (spec §7.1, §7.10).
 *
 * This is the only file under src/tui allowed to mint SafeText (tests/safe-text.test.ts). Nothing
 * here turns an arbitrary string into SafeText: styles wrap SafeText in our own SGR codes, glyphs
 * and padding come from our own constants, and safeSlice/expandTabs take SafeText and check at
 * runtime that a cut never lands inside an escape sequence or a surrogate pair.
 *
 * Pure: options are passed in; nothing reads the environment or a stream at import.
 */

export interface ThemeOptions {
  /** SGR colours and attributes (bold, italic). The editor cursor is drawn even when this is off. */
  readonly color: boolean;
  /** ASCII fallbacks for glyphs and spinner frames. */
  readonly ascii: boolean;
}

export interface ThemeEnvironment {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly platform: NodeJS.Platform;
  readonly isTTY: boolean;
  readonly mode: "rich" | "line";
}

/** NO_COLOR wins, then FORCE_COLOR (not "0"), then a TTY whose TERM is not dumb. */
export function themeOptions(environment: ThemeEnvironment): ThemeOptions {
  const { env, platform, isTTY, mode } = environment;
  const ascii = useAsciiGlyphs(env, platform, mode);
  if (env.NO_COLOR !== undefined) return { color: false, ascii };
  if (env.FORCE_COLOR !== undefined) return { color: env.FORCE_COLOR !== "0", ascii };
  return { color: isTTY && env.TERM !== "dumb", ascii };
}

type Style = (text: SafeText) => SafeText;

export interface ThemeStyles {
  readonly bold: Style;
  readonly italic: Style;
  /** The one brand accent (purple 135, the mascot's suit): prompt, spinner, the ● of answers and tools, selected rows. */
  readonly accent: Style;
  /** Body text: the terminal's own foreground. */
  readonly text: Style;
  /** Secondary text: hints, labels, the answer tag, the status line. */
  readonly textMuted: Style;
  /** Structure: rules, borders, gutters, line numbers, the thought line. */
  readonly textFaint: Style;
  readonly success: Style;
  readonly warning: Style;
  readonly danger: Style;
  /** Every role label (architect, coder, advisor…). */
  readonly info: Style;
  /** Inline code in answers. */
  readonly code: Style;
  readonly diffAddBg: Style;
  readonly diffDelBg: Style;
  /** Inverse video for the editor's own cursor; drawn even without colour. */
  readonly cursor: Style;
  /* Colour-named styles kept as aliases of the semantic tokens, so older views still compile. */
  /** @deprecated alias of textMuted (no longer SGR 2). */
  readonly dim: Style;
  /** @deprecated alias of danger. */
  readonly red: Style;
  /** @deprecated alias of success. */
  readonly green: Style;
  /** @deprecated alias of warning. */
  readonly yellow: Style;
  /** @deprecated alias of info. */
  readonly cyan: Style;
  /** @deprecated alias of textFaint. */
  readonly gray: Style;
  /** @deprecated alias of textFaint. */
  readonly border: Style;
  /** @deprecated alias of textMuted. */
  readonly muted: Style;
  /** @deprecated alias of info. */
  readonly violet: Style;
  /** @deprecated alias of info. */
  readonly blue: Style;
}

export interface Theme {
  readonly options: ThemeOptions;
  readonly style: ThemeStyles;
  readonly glyph: Readonly<Record<GlyphName, SafeText>>;
  readonly spinner: readonly SafeText[];
}

/** The palette as SGR parameters (one accent; every other colour has a meaning). */
export const PALETTE = Object.freeze({
  /** Brand purple #af5fff (xterm-256 135). */
  accent: "38;5;135",
  textMuted: "38;5;245",
  textFaint: "38;5;240",
  success: "38;5;114",
  warning: "38;5;179",
  danger: "38;5;203",
  info: "38;5;75",
  code: "38;5;152",
  diffAddBg: "48;5;22",
  diffDelBg: "48;5;52",
});

const identity: Style = (text) => text;

/**
 * A style that survives nesting: an inner close of the same attribute (or a full reset) inside the
 * text re-opens this style right after, so `muted("a " + accent("b") + " c")` keeps " c" muted.
 */
const sgr = (open: string, close: string, enabled: boolean): Style => {
  if (!enabled) return identity;
  const start = `\u001b[${open}m`;
  const end = `\u001b[${close}m`;
  const reset = "\u001b[0m";
  return (text) => {
    const reopened = text.includes("\u001b") ? text.replaceAll(end, `${end}${start}`).replaceAll(reset, `${reset}${start}`) : text;
    return trustAsSafeText(`${start}${reopened}${end}`);
  };
};

function mintAll<K extends string>(table: Readonly<Record<K, string>>): Readonly<Record<K, SafeText>> {
  const entries = Object.entries(table) as [K, string][];
  return Object.freeze(Object.fromEntries(entries.map(([name, value]) => [name, trustAsSafeText(value)])) as Record<K, SafeText>);
}

export function createTheme(options: ThemeOptions): Theme {
  const on = options.color;
  const fg = (code: string): Style => sgr(code, "39", on);
  const bg = (code: string): Style => sgr(code, "49", on);
  const textMuted = fg(PALETTE.textMuted);
  const textFaint = fg(PALETTE.textFaint);
  const success = fg(PALETTE.success);
  const warning = fg(PALETTE.warning);
  const danger = fg(PALETTE.danger);
  const info = fg(PALETTE.info);
  const style: ThemeStyles = Object.freeze({
    bold: sgr("1", "22", on),
    italic: sgr("3", "23", on),
    accent: fg(PALETTE.accent),
    text: identity,
    textMuted,
    textFaint,
    success,
    warning,
    danger,
    info,
    code: fg(PALETTE.code),
    diffAddBg: bg(PALETTE.diffAddBg),
    diffDelBg: bg(PALETTE.diffDelBg),
    cursor: sgr("7", "27", true),
    dim: textMuted,
    red: danger,
    green: success,
    yellow: warning,
    cyan: info,
    gray: textFaint,
    border: textFaint,
    muted: textMuted,
    violet: info,
    blue: info,
  });
  const glyph = mintAll(options.ascii ? ASCII_GLYPHS : UNICODE_GLYPHS);
  const spinner = Object.freeze((options.ascii ? SPINNER_ASCII : SPINNER_UNICODE).map((frame) => trustAsSafeText(frame)));
  return Object.freeze({ options: Object.freeze({ ...options }), style, glyph, spinner });
}

/** One pixel of a picture: an xterm-256 colour index, or undefined for transparent. */
export type Pixel = number | undefined;

const colourIndex = (pixel: Pixel): number | undefined =>
  pixel !== undefined && Number.isInteger(pixel) && pixel >= 0 && pixel <= 255 ? pixel : undefined;

/** Two stacked pixels as one cell; each cell closes its own colours so nothing bleeds past it. */
function halfBlockCell(top: Pixel, bottom: Pixel): string {
  const upper = colourIndex(top);
  const lower = colourIndex(bottom);
  if (upper !== undefined && lower !== undefined) return `\u001b[38;5;${upper};48;5;${lower}m${HALF_BLOCK_UPPER}\u001b[39;49m`;
  if (upper !== undefined) return `\u001b[38;5;${upper}m${HALF_BLOCK_UPPER}\u001b[39m`;
  if (lower !== undefined) return `\u001b[38;5;${lower}m${HALF_BLOCK_LOWER}\u001b[39m`;
  return " ";
}

/**
 * Raw 256-colour pixel art, two pixel rows per text row: ▀ with fg = top and bg = bottom, ▄ with
 * fg = bottom when only the bottom is set, ▀ fg-only when only the top is set, a space when both are
 * transparent. Indexes outside 0–255 are transparent. Blank without colour (callers hide it then).
 */
export function pixelArt(pixels: readonly (readonly Pixel[])[], theme: Theme): SafeText[] {
  return Array.from({ length: Math.ceil(pixels.length / 2) }, (_, row) => {
    const top = pixels[row * 2] ?? [];
    const bottom = pixels[row * 2 + 1] ?? [];
    const width = Math.max(top.length, bottom.length);
    const cells = Array.from({ length: width }, (__, x) => (theme.options.color ? halfBlockCell(top[x], bottom[x]) : " "));
    return trustAsSafeText(cells.join(""));
  });
}

/** Resets every SGR attribute; wrap.ts closes a styled row with it. */
export const SGR_RESET: SafeText = trustAsSafeText("\u001b[0m");

const whole = (n: number): number => (Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0);
const EMPTY: SafeText = trustAsSafeText("");

/**
 * The terminal control sequences the rich engine writes (terminal.ts, live-region.ts). They are
 * SafeText minted here from constants and numbers, so the one write path takes SafeText only and
 * there is no second brand a cast could forge past the SafeText scan.
 */
export const control = Object.freeze({
  /** Cursor up `n` rows; nothing for 0 (CSI 0 A would move one row). */
  up: (n: number): SafeText => (whole(n) > 0 ? trustAsSafeText(`\u001b[${whole(n)}A`) : EMPTY),
  carriageReturn: trustAsSafeText("\r"),
  newline: trustAsSafeText("\r\n"),
  eraseDown: trustAsSafeText("\u001b[J"),
  eraseLine: trustAsSafeText("\u001b[2K"),
  /** Ctrl+L: clears the screen and homes the cursor; the scrollback is kept. */
  clearScreen: trustAsSafeText("\u001b[2J\u001b[H"),
  syncStart: trustAsSafeText("\u001b[?2026h"),
  syncEnd: trustAsSafeText("\u001b[?2026l"),
  pasteOn: trustAsSafeText("\u001b[?2004h"),
  pasteOff: trustAsSafeText("\u001b[?2004l"),
  cursorHide: trustAsSafeText("\u001b[?25l"),
  cursorShow: trustAsSafeText("\u001b[?25h"),
});

const isHigh = (code: number): boolean => code >= 0xd800 && code <= 0xdbff;
const isLow = (code: number): boolean => code >= 0xdc00 && code <= 0xdfff;

/** Escape sequences of one text as [start, end) pairs, found left to right as segment() does. */
interface EscapeRanges {
  readonly text: string;
  readonly starts: readonly number[];
  readonly ends: readonly number[];
}

function escapeRanges(text: string): EscapeRanges {
  const starts: number[] = [];
  const ends: number[] = [];
  for (let at = text.indexOf("\u001b"); at !== -1; at = text.indexOf("\u001b", ends.at(-1))) {
    starts.push(at);
    ends.push(at + escapeLength(text, at));
  }
  return { text, starts, ends };
}

/**
 * The ranges of the last text cut. Callers cut one text many times in a row (splitLines, wrap), so
 * scanning it once keeps those loops linear instead of rescanning from 0 at every cut.
 */
let lastRanges: EscapeRanges = escapeRanges("");

function rangesOf(text: string): EscapeRanges {
  if (lastRanges.text !== text) lastRanges = escapeRanges(text);
  return lastRanges;
}

/** True when `index` is a place the text may be cut: not inside an escape sequence or surrogate pair. */
function isBoundary(text: string, index: number): boolean {
  if (index === 0 || index === text.length) return true;
  if (isHigh(text.charCodeAt(index - 1)) && isLow(text.charCodeAt(index))) return false;
  const { starts, ends } = rangesOf(text);
  // The last sequence starting before `index` is the only one that can contain it.
  let low = 0;
  let high = starts.length - 1;
  let found = -1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if ((starts[mid] ?? Number.POSITIVE_INFINITY) < index) {
      found = mid;
      low = mid + 1;
    } else high = mid - 1;
  }
  return found === -1 || index >= (ends[found] ?? 0);
}

/**
 * The part of a SafeText between two cut points. Throws RangeError when a cut is out of range or
 * falls inside an escape sequence or a surrogate pair, so a slice never carries half a sequence.
 */
export function safeSlice(text: SafeText, start: number, end: number = text.length): SafeText {
  const valid = Number.isInteger(start) && Number.isInteger(end) && start >= 0 && start <= end && end <= text.length;
  if (!valid || !isBoundary(text, start) || !isBoundary(text, end)) {
    throw new RangeError(`safeSlice: [${start}, ${end}) is not a safe cut of a ${text.length}-unit text`);
  }
  return trustAsSafeText(text.slice(start, end));
}

/** Tabs become two spaces (§7.5), so every cell is predictable. */
export function expandTabs(text: SafeText): SafeText {
  return text.includes("\t") ? trustAsSafeText(text.replaceAll("\t", "  ")) : text;
}

/** `count` spaces (none for zero, negative or non-finite counts). */
export function spaces(count: number): SafeText {
  return trustAsSafeText(" ".repeat(whole(count)));
}

/** A glyph repeated `count` times (rules and box borders). */
export function repeatGlyph(glyph: SafeText, count: number): SafeText {
  return trustAsSafeText(glyph.repeat(whole(count)));
}

/** A clean hairline horizontal divider across `width` cells. */
export function rule(width: number, theme: Theme): SafeText {
  return theme.style.textFaint(repeatGlyph(theme.glyph.horizontal, Math.max(1, width)));
}
