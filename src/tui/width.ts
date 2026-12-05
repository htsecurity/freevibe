/**
 * Terminal cell widths (spec §7.1): how many columns a character takes, so live lines can be
 * pre-wrapped to `columns − 1` and the rows a frame used can be recomputed after a resize.
 *
 * - Combining marks, joiners, variation selectors and other default-ignorable code points: 0
 *   (except U+00AD SOFT HYPHEN, which wcwidth terminals draw in one cell).
 * - East Asian Wide and Fullwidth characters and emoji with emoji presentation: 2.
 * - Everything else, East Asian Ambiguous included (`…`, `·`, `▍`): 1, as Western terminals do.
 * - A grapheme is the sum of its code points (wcwidth terminals draw a Devanagari conjunct in 2
 *   cells), except emoji sequences (ZWJ, VS16, flags, keycaps), which modern terminals draw as 2.
 * Escape sequences in the text (our own SGR styling) take no cells.
 *
 * Pure: no environment or stream is read.
 */

const graphemes = new Intl.Segmenter("en", { granularity: "grapheme" });

const ZERO_WIDTH = /^[\p{Mn}\p{Me}\p{Default_Ignorable_Code_Point}\p{Cc}\p{Cf}\p{Cs}]$/u;
const EMOJI_PRESENTATION = /^\p{Emoji_Presentation}$/u;
const PICTOGRAPHIC = /\p{Extended_Pictographic}/u;
const REGIONAL_INDICATOR = /^[\u{1f1e6}-\u{1f1ff}]{2}$/u;
const VS16 = "\ufe0f";
const ZWJ = "\u200d";
const KEYCAP = "\u20e3";
/** Default-ignorable, yet wcwidth terminals (xterm.js included) draw it in one cell. */
const SOFT_HYPHEN = 0xad;

/** East Asian Wide (W) and Fullwidth (F) ranges outside the emoji blocks (Unicode 15). */
const WIDE_RANGES: readonly (readonly [number, number])[] = [
  [0x1100, 0x115f],
  [0x2e80, 0x303e],
  [0x3041, 0x33ff],
  [0x3400, 0x4dbf],
  [0x4e00, 0x9fff],
  [0xa000, 0xa4cf],
  [0xa960, 0xa97f],
  [0xac00, 0xd7a3],
  [0xf900, 0xfaff],
  [0xfe10, 0xfe19],
  [0xfe30, 0xfe6f],
  [0xff00, 0xff60],
  [0xffe0, 0xffe6],
  [0x16fe0, 0x16fe4],
  [0x17000, 0x18cd5],
  [0x1b000, 0x1b2ff],
  [0x1f200, 0x1f265],
  [0x20000, 0x2fffd],
  [0x30000, 0x3fffd],
];

/** Hangul Jungseong and Jongseong: they join the preceding syllable and take no cell. */
const HANGUL_MEDIAL: readonly [number, number] = [0x1160, 0x11ff];

function inRanges(code: number, ranges: readonly (readonly [number, number])[]): boolean {
  let low = 0;
  let high = ranges.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const range = ranges[mid];
    if (range === undefined) return false;
    if (code < range[0]) high = mid - 1;
    else if (code > range[1]) low = mid + 1;
    else return true;
  }
  return false;
}

export type CellWidth = 0 | 1 | 2;

/** Cells taken by one code point on its own. */
export function codePointWidth(code: number): CellWidth {
  if (code === SOFT_HYPHEN) return 1;
  const char = String.fromCodePoint(code);
  if (ZERO_WIDTH.test(char)) return 0;
  if (code >= HANGUL_MEDIAL[0] && code <= HANGUL_MEDIAL[1]) return 0;
  if (EMOJI_PRESENTATION.test(char) || inRanges(code, WIDE_RANGES)) return 2;
  return 1;
}

/** Cells taken by one user-perceived character (an `Intl.Segmenter` grapheme). */
export function graphemeWidth(grapheme: string): number {
  if (REGIONAL_INDICATOR.test(grapheme)) return 2;
  const isEmojiSequence = PICTOGRAPHIC.test(grapheme) && (grapheme.includes(ZWJ) || grapheme.includes(VS16));
  if (isEmojiSequence || grapheme.includes(KEYCAP)) return 2;
  let width = 0;
  for (const char of grapheme) width += codePointWidth(char.codePointAt(0) ?? 0);
  return width;
}

export type Segment =
  | { readonly kind: "escape"; readonly text: string; readonly start: number }
  | { readonly kind: "char"; readonly text: string; readonly width: number; readonly start: number };

const ESC = "\u001b";

/** Length of the escape sequence starting at `index` (which holds ESC); 1 for a lone ESC. */
export function escapeLength(text: string, index: number): number {
  const next = text.charCodeAt(index + 1);
  if (Number.isNaN(next)) return 1;
  if (next !== 0x5b) return 2;
  let end = index + 2;
  while (end < text.length) {
    const code = text.charCodeAt(end);
    end += 1;
    if (code >= 0x40 && code <= 0x7e) return end - index;
  }
  return end - index;
}

/** Splits text into escape sequences (0 cells) and graphemes with their widths. */
export function segment(text: string): Segment[] {
  const out: Segment[] = [];
  let index = 0;
  while (index < text.length) {
    const escAt = text.indexOf(ESC, index);
    const plainEnd = escAt === -1 ? text.length : escAt;
    for (const { segment: grapheme, index: at } of graphemes.segment(text.slice(index, plainEnd))) {
      out.push({ kind: "char", text: grapheme, width: graphemeWidth(grapheme), start: index + at });
    }
    if (escAt === -1) break;
    const length = escapeLength(text, escAt);
    out.push({ kind: "escape", text: text.slice(escAt, escAt + length), start: escAt });
    index = escAt + length;
  }
  return out;
}

/** Cells the text takes on one row (escape sequences take none). */
export function textWidth(text: string): number {
  let width = 0;
  for (const part of segment(text)) if (part.kind === "char") width += part.width;
  return width;
}

/** Rows the text takes when written at `columns` with autowrap; a wide character never splits. */
export function rowsAt(text: string, columns: number): number {
  const limit = Math.max(1, Math.floor(columns));
  let rows = 1;
  let column = 0;
  for (const part of segment(text)) {
    if (part.kind !== "char" || part.width === 0) continue;
    if (column + part.width > limit) {
      rows += 1;
      column = part.width;
    } else column += part.width;
  }
  return rows;
}
