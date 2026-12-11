/**
 * The arena board's big $ counters: a 3×5 pixel font drawn with half blocks, two pixel rows per text row,
 * so a figure such as `$0.0123` is three rows tall. Only in Unicode mode (FREEVIBE_ASCII and non-UTF-8
 * terminals get the one-row bold counter instead, see arena-board.ts).
 */
import { HALF_BLOCK_LOWER, HALF_BLOCK_UPPER } from "../../tui/glyphs.js";
import { joinSafe, ui, type SafeText } from "../../lib/safe-text.js";
import { spaces, type Theme } from "../../tui/theme.js";
import { label } from "./format.js";

/** Text rows of one big figure. */
export const BIG_ROWS = 3;

/** Pixel rows, top to bottom; `#` is lit. */
const FONT: Readonly<Record<string, readonly string[]>> = {
  "0": ["###", "#.#", "#.#", "#.#", "###"],
  "1": [".#.", "##.", ".#.", ".#.", "###"],
  "2": ["###", "..#", "###", "#..", "###"],
  "3": ["###", "..#", "###", "..#", "###"],
  "4": ["#.#", "#.#", "###", "..#", "..#"],
  "5": ["###", "#..", "###", "..#", "###"],
  "6": ["###", "#..", "###", "#.#", "###"],
  "7": ["###", "..#", "..#", "..#", "..#"],
  "8": ["###", "#.#", "###", "#.#", "###"],
  "9": ["###", "#.#", "###", "..#", "###"],
  ".": [".", ".", ".", ".", "#"],
};

const lit = (rows: readonly string[], row: number, column: number): boolean => rows[row]?.[column] === "#";

/** One text cell from two stacked pixels. */
function cell(top: boolean, bottom: boolean, theme: Theme): SafeText {
  if (top && bottom) return theme.glyph.barFull;
  if (top) return label(HALF_BLOCK_UPPER, 1);
  if (bottom) return label(HALF_BLOCK_LOWER, 1);
  return spaces(1);
}

/** The three text rows of one character of the font (unknown characters are blank). */
function glyphRows(char: string, theme: Theme): readonly SafeText[] {
  const rows = FONT[char] ?? ["...", "...", "...", "...", "..."];
  const width = rows[0]?.length ?? 0;
  return Array.from({ length: BIG_ROWS }, (_, row) => joinSafe(Array.from({ length: width }, (__, column) => cell(lit(rows, row * 2, column), lit(rows, row * 2 + 1, column), theme))));
}

/** Cells a figure takes: each character's width plus one gap between characters. */
export function bigWidth(figure: string): number {
  const chars = [...figure];
  return chars.reduce((sum, char) => sum + (FONT[char]?.[0]?.length ?? 3), 0) + Math.max(0, chars.length - 1);
}

/** The figure's digits as three rows, plus a small `$` before the top row (a price tag), all in `paint`. */
export function bigMoney(figure: string, theme: Theme, paint: (text: SafeText) => SafeText): readonly SafeText[] {
  const glyphs = [...figure].map((char) => glyphRows(char, theme));
  const dollar = ui({ en: "$ ", es: "$ " });
  return Array.from({ length: BIG_ROWS }, (_, row) => joinSafe([
    row === 0 ? theme.style.bold(paint(dollar)) : spaces(2),
    paint(joinSafe(glyphs.map((rows) => rows[row] ?? spaces(1)), spaces(1))),
  ]));
}

/** The figure a big counter shows: four decimals under $10, then cents. */
export function moneyFigure(amount: number): string {
  const safe = Number.isFinite(amount) ? Math.max(0, amount) : 0;
  return safe < 10 ? safe.toFixed(4) : safe.toFixed(2);
}
