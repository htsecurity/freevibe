/**
 * The interface's glyphs (spec §7.1): only `✓ ✗ ! › ● ○ ↪ │ ─ ╭ ╮ ╰ ╯`, the redesign's `✻ ⎿ █ ░ → ⇧ ⏵ ★ ✎`
 * and Braille spinner frames,
 * each one cell wide in every terminal. No `⚠` and no emoji: their width is ambiguous. `▍` (the
 * header mark of §7.2) and `…` are kept because the existing CLI already prints them. `·` (dim) fills
 * the cell a wide character leaves at the end of a box row, so it never reads as a space (§7.4).
 *
 * These are plain strings; theme.ts turns them into SafeText.
 */

export type GlyphName =
  | "ok"
  | "fail"
  | "warn"
  | "prompt"
  | "active"
  | "idle"
  | "fallback"
  | "vertical"
  | "horizontal"
  | "topLeft"
  | "topRight"
  | "bottomLeft"
  | "bottomRight"
  | "mark"
  | "ellipsis"
  | "gap"
  | "thought"
  | "result"
  | "barFull"
  | "barEmpty"
  | "arrow"
  | "shift"
  | "mode"
  | "score"
  | "write";

export type GlyphSet = Readonly<Record<GlyphName, string>>;

export const UNICODE_GLYPHS: GlyphSet = Object.freeze({
  ok: "✓",
  fail: "✗",
  warn: "!",
  prompt: "›",
  active: "●",
  idle: "○",
  fallback: "↪",
  vertical: "│",
  horizontal: "─",
  topLeft: "╭",
  topRight: "╮",
  bottomLeft: "╰",
  bottomRight: "╯",
  mark: "▍",
  ellipsis: "…",
  gap: "·",
  thought: "✻",
  result: "⎿",
  barFull: "█",
  barEmpty: "░",
  arrow: "→",
  shift: "⇧",
  mode: "⏵",
  score: "★",
  write: "✎",
});

/** Line mode on win32 (classic consoles), `FREEVIBE_ASCII=1`, non-UTF-8 locales, `TERM=dumb` (see useAsciiGlyphs). */
export const ASCII_GLYPHS: GlyphSet = Object.freeze({
  ok: "+",
  fail: "x",
  warn: "!",
  prompt: ">",
  active: "*",
  idle: "o",
  fallback: "->",
  vertical: "|",
  horizontal: "-",
  topLeft: "+",
  topRight: "+",
  bottomLeft: "+",
  bottomRight: "+",
  mark: "|",
  ellipsis: "...",
  gap: ".",
  thought: "*",
  result: "`-",
  barFull: "#",
  barEmpty: "-",
  arrow: "->",
  shift: "Shift+",
  mode: ">",
  score: "*",
  write: "~",
});

/**
 * Half blocks for pixel art (the welcome mascot). Outside the closed glyph set on purpose: they are
 * drawn only with colour and Unicode glyphs, so they need no ASCII fallback.
 */
export const HALF_BLOCK_UPPER = "\u2580";
export const HALF_BLOCK_LOWER = "\u2584";

export const SPINNER_UNICODE: readonly string[] = Object.freeze(["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"]);
export const SPINNER_ASCII: readonly string[] = Object.freeze(["|", "/", "-", "\\"]);

/** Terminals whose font or encoding cannot be trusted with the Unicode set. */
const ASCII_TERMS: ReadonlySet<string> = new Set(["dumb", "linux"]);
const UTF8_LOCALE = /utf-?8/iu;

/** The locale that decides the character set: the first of LC_ALL, LC_CTYPE, LANG that is set and not empty. */
function ctypeLocale(env: Readonly<Record<string, string | undefined>>): string | undefined {
  return [env.LC_ALL, env.LC_CTYPE, env.LANG].find((value) => value !== undefined && value !== "");
}

/**
 * ASCII fallbacks (§7.1) are used with `FREEVIBE_ASCII=1`, in line mode on win32, on `TERM=dumb` and the
 * Linux console, and when the locale is set to something that is not UTF-8 (`C`, `POSIX`, `es_ES.ISO8859-1`):
 * there every border would show as mojibake. No locale variable at all (a bare macOS launch) keeps Unicode.
 */
export function useAsciiGlyphs(env: Readonly<Record<string, string | undefined>>, platform: NodeJS.Platform, mode: "rich" | "line"): boolean {
  if (env.FREEVIBE_ASCII === "1") return true;
  if (mode === "line" && platform === "win32") return true;
  if (env.TERM !== undefined && ASCII_TERMS.has(env.TERM)) return true;
  const locale = ctypeLocale(env);
  return locale !== undefined && !UTF8_LOCALE.test(locale);
}
