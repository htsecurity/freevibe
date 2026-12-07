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

/** Line mode on win32 (classic consoles) and `FREEVIBE_ASCII=1`. */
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

/** ASCII fallbacks are used in line mode on win32 or with `FREEVIBE_ASCII=1` (§7.1). */
export function useAsciiGlyphs(env: Readonly<Record<string, string | undefined>>, platform: NodeJS.Platform, mode: "rich" | "line"): boolean {
  if (env.FREEVIBE_ASCII === "1") return true;
  return mode === "line" && platform === "win32";
}
