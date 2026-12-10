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

/** What the user can pick with /theme, the saved setting or FREEVIBE_THEME. */
export const THEME_CHOICES = ["auto", "dark", "light", "high-contrast", "none"] as const;
export type ThemeChoice = (typeof THEME_CHOICES)[number];
/** A set of colours. `auto` resolves to one of these; `none` is no colour at all. */
export type PaletteName = "dark" | "light" | "high-contrast";

export const isThemeChoice = (value: unknown): value is ThemeChoice => (THEME_CHOICES as readonly unknown[]).includes(value);

export interface ThemeOptions {
  /** SGR colours and attributes (bold, italic). The editor cursor is drawn even when this is off. */
  readonly color: boolean;
  /** ASCII fallbacks for glyphs and spinner frames. */
  readonly ascii: boolean;
  /** Which colours to paint with (default: dark, the palette freevibe always had). */
  readonly palette?: PaletteName;
  /** One still mark instead of the animated spinner frames, so a waiting status repaints only when its text changes. */
  readonly reducedMotion?: boolean;
  /**
   * Line mode (--plain, FREEVIBE_TUI=plain, the saved setting, TERM=dumb, a pipe): text is printed once,
   * top to bottom, for screen readers and simple terminals. Views skip box art and hints about keys that
   * line mode does not have.
   */
  readonly plain?: boolean;
}

export interface ThemeEnvironment {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly platform: NodeJS.Platform;
  readonly isTTY: boolean;
  readonly mode: "rich" | "line";
  /** The theme saved in app.json (/theme). FREEVIBE_THEME, when valid, wins over it. */
  readonly saved?: ThemeChoice;
}

/** COLORFGBG background fields that mean a light background (white and bright white). */
const LIGHT_BACKGROUNDS: ReadonlySet<string> = new Set(["7", "15"]);

/**
 * The background some terminals report in COLORFGBG ("fg;bg" or "fg;default;bg"): light for 7 or 15,
 * dark for any other colour number, undefined when the variable is missing or says nothing usable.
 */
export function paletteFromColorFgBg(value: string | undefined): PaletteName | undefined {
  const background = value?.split(";").at(-1)?.trim();
  if (background === undefined || !/^\d{1,3}$/u.test(background)) return undefined;
  return LIGHT_BACKGROUNDS.has(background) ? "light" : "dark";
}

/** FREEVIBE_THEME (when it names a theme), else the saved choice, else auto. */
export function themeChoice(env: Readonly<Record<string, string | undefined>>, saved?: ThemeChoice): ThemeChoice {
  const fromEnv = env.FREEVIBE_THEME?.trim().toLowerCase();
  return isThemeChoice(fromEnv) ? fromEnv : saved ?? "auto";
}

/** The palette for a choice; `auto` asks COLORFGBG and falls back to dark. */
export function resolvePalette(env: Readonly<Record<string, string | undefined>>, saved?: ThemeChoice): PaletteName {
  const choice = themeChoice(env, saved);
  if (choice === "auto" || choice === "none") return paletteFromColorFgBg(env.COLORFGBG) ?? "dark";
  return choice;
}

/**
 * The environment with the saved theme filled in as FREEVIBE_THEME when the variable does not already
 * name one, for code that builds its theme from an environment only (the rich screen's own theme).
 */
export function withSavedTheme(env: Readonly<Record<string, string | undefined>>, saved: ThemeChoice | undefined): Readonly<Record<string, string | undefined>> {
  return saved === undefined ? env : { ...env, FREEVIBE_THEME: themeChoice(env, saved) };
}

/**
 * Colour: the `none` theme and NO_COLOR (set and not empty) turn it off, then FORCE_COLOR (not "0")
 * decides; without it, line mode is plain text and rich mode has colour on a TTY whose TERM is not dumb.
 * The palette comes from FREEVIBE_THEME, the saved theme or COLORFGBG. FREEVIBE_REDUCED_MOTION=1 (and
 * line mode) stills the spinner.
 */
export function themeOptions(environment: ThemeEnvironment): ThemeOptions {
  const { env, platform, isTTY, mode, saved } = environment;
  const base = {
    ascii: useAsciiGlyphs(env, platform, mode),
    palette: resolvePalette(env, saved),
    reducedMotion: mode === "line" || env.FREEVIBE_REDUCED_MOTION === "1",
    plain: mode === "line",
  };
  if (themeChoice(env, saved) === "none") return { ...base, color: false };
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== "") return { ...base, color: false };
  if (env.FORCE_COLOR !== undefined) return { ...base, color: env.FORCE_COLOR !== "0" };
  return { ...base, color: mode === "rich" && isTTY && env.TERM !== "dumb" };
}

type Style = (text: SafeText) => SafeText;

export interface ThemeStyles {
  readonly bold: Style;
  readonly italic: Style;
  /** The one brand accent (purple, the mascot's suit): prompt, spinner, the ● of answers and tools, selected rows. */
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

/** One palette: SGR parameters per token (one accent; every other colour has a meaning). An empty value paints nothing. */
export type Palette = Readonly<Record<"accent" | "textMuted" | "textFaint" | "success" | "warning" | "danger" | "info" | "code" | "diffAddBg" | "diffDelBg", string>>;

/**
 * For dark backgrounds: the colours freevibe always had. Every text colour is at least 4.5:1 on black
 * (tests/tui-theme-contrast.test.ts computes it); textFaint was 240 (2.95:1) before v0.4.
 */
export const PALETTE_DARK: Palette = Object.freeze({
  /** Brand purple #af5fff (xterm-256 135). */
  accent: "38;5;135",
  textMuted: "38;5;245",
  textFaint: "38;5;244",
  success: "38;5;114",
  warning: "38;5;179",
  danger: "38;5;203",
  info: "38;5;75",
  code: "38;5;152",
  /* Diff rows set their own white text: with only a background, a white terminal still on this
     palette showed its black text on dark red (1.49:1). */
  diffAddBg: "38;5;231;48;5;22",
  diffDelBg: "38;5;231;48;5;52",
});

/**
 * For light backgrounds: every text colour is at least 4.5:1 on white and on Solarized light (#fdf6e3).
 * Diff rows paint black text on a pale background, so they read the same whatever the terminal's own text colour is.
 */
export const PALETTE_LIGHT: Palette = Object.freeze({
  /** Brand purple, darkened: #8700d7 (xterm-256 92). */
  accent: "38;5;92",
  textMuted: "38;5;239",
  textFaint: "38;5;241",
  success: "38;5;22",
  warning: "38;5;94",
  danger: "38;5;124",
  info: "38;5;25",
  code: "38;5;24",
  diffAddBg: "38;5;16;48;5;194",
  diffDelBg: "38;5;16;48;5;224",
});

/**
 * High contrast on any background: no grey and no coloured text. Everything is written in the terminal's
 * own text colour (the strongest contrast its profile has); emphasis is bold, code is underlined, and
 * meaning is carried by the words and marks (✓ ✗ ! + −). Diff rows are black on a pale background.
 */
export const PALETTE_HIGH_CONTRAST: Palette = Object.freeze({
  accent: "1",
  textMuted: "",
  textFaint: "",
  success: "1",
  warning: "1",
  danger: "1",
  info: "",
  code: "4",
  diffAddBg: "38;5;16;48;5;194",
  diffDelBg: "38;5;16;48;5;224",
});

export const PALETTES: Readonly<Record<PaletteName, Palette>> = Object.freeze({ dark: PALETTE_DARK, light: PALETTE_LIGHT, "high-contrast": PALETTE_HIGH_CONTRAST });

/** The dark palette under its old name (older views and tests read it). */
export const PALETTE = PALETTE_DARK;

const identity: Style = (text) => text;

const COLOUR_PARAMS = /(?:^|;)[34]8;5;\d+/gu;

/** The SGR parameters that undo `open`: 22 for bold, 24 for underline, 39 for a foreground, 49 for a background. */
export function sgrClose(open: string): string {
  const attributes = open.replace(COLOUR_PARAMS, "").split(";");
  return [
    ...(attributes.includes("1") ? ["22"] : []),
    ...(attributes.includes("4") ? ["24"] : []),
    ...(/(?:^|;)38;5;\d+/u.test(open) ? ["39"] : []),
    ...(/(?:^|;)48;5;\d+/u.test(open) ? ["49"] : []),
  ].join(";");
}

/**
 * A style that survives nesting: an inner close of the same attribute (or a full reset) inside the
 * text re-opens this style right after, so `muted("a " + accent("b") + " c")` keeps " c" muted. A style
 * that sets several attributes ("39;49") is re-opened after an inner close of any one of them.
 */
const sgr = (open: string, close: string, enabled: boolean): Style => {
  if (!enabled || open === "") return identity;
  const start = `\u001b[${open}m`;
  const end = `\u001b[${close}m`;
  const parts = close.split(";");
  const closers = ["\u001b[0m", end, ...(parts.length > 1 ? parts.map((part) => `\u001b[${part}m`) : [])];
  return (text) => {
    const reopened = text.includes("\u001b") ? closers.reduce((result, closer) => result.replaceAll(closer, `${closer}${start}`), text as string) : text;
    return trustAsSafeText(`${start}${reopened}${end}`);
  };
};

function mintAll<K extends string>(table: Readonly<Record<K, string>>): Readonly<Record<K, SafeText>> {
  const entries = Object.entries(table) as [K, string][];
  return Object.freeze(Object.fromEntries(entries.map(([name, value]) => [name, trustAsSafeText(value)])) as Record<K, SafeText>);
}

export function createTheme(options: ThemeOptions): Theme {
  const on = options.color;
  const palette = PALETTES[options.palette ?? "dark"];
  const paint = (code: string): Style => sgr(code, sgrClose(code), on);
  const textMuted = paint(palette.textMuted);
  const textFaint = paint(palette.textFaint);
  const success = paint(palette.success);
  const warning = paint(palette.warning);
  const danger = paint(palette.danger);
  const info = paint(palette.info);
  const style: ThemeStyles = Object.freeze({
    bold: sgr("1", "22", on),
    italic: sgr("3", "23", on),
    accent: paint(palette.accent),
    text: identity,
    textMuted,
    textFaint,
    success,
    warning,
    danger,
    info,
    code: paint(palette.code),
    diffAddBg: paint(palette.diffAddBg),
    diffDelBg: paint(palette.diffDelBg),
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
  const frames = options.reducedMotion ? [glyph.active] : (options.ascii ? SPINNER_ASCII : SPINNER_UNICODE).map((frame) => trustAsSafeText(frame));
  const spinner = Object.freeze(frames);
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
