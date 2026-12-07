import { joinSafe, type SafeText } from "../lib/safe-text.js";
import { SGR_RESET, expandTabs, safeSlice, spaces, type Theme } from "./theme.js";
import { segment, textWidth, type Segment } from "./width.js";

/**
 * Wrapping and cutting by terminal cells (spec §7.1: every live line is pre-wrapped to
 * `columns − 1`; §7.9: the footer is cut from the right). Works on SafeText that may carry our own
 * SGR styling: a style open at a break is closed at the end of the row and reopened on the next.
 * Rows are built only from safe slices of the input, so nothing new can enter the text.
 */

// eslint-disable-next-line no-control-regex -- our own SGR sequences are what this recognises
const SGR = /^\u001b\[([0-9;]*)m$/;

/** What an SGR code sets, so its closing code can cancel it; undefined for codes we do not track. */
function sgrGroup(code: number): string | undefined {
  if (code === 1 || code === 2 || code === 22) return "intensity";
  if (code === 3 || code === 23) return "italic";
  if (code === 7 || code === 27) return "inverse";
  if ((code >= 30 && code <= 39) || (code >= 90 && code <= 97)) return "foreground";
  if ((code >= 40 && code <= 49) || (code >= 100 && code <= 107)) return "background";
  return undefined;
}

const CLOSING = new Set([22, 23, 27, 39, 49]);

/** Splits on `\n` (each part is a safe slice). */
export function splitLines(text: SafeText): SafeText[] {
  const lines: SafeText[] = [];
  let start = 0;
  for (let at = text.indexOf("\n"); at !== -1; at = text.indexOf("\n", start)) {
    lines.push(safeSlice(text, start, at));
    start = at + 1;
  }
  lines.push(safeSlice(text, start));
  return lines;
}

/** A row as a token range [start, end) of one line's segments. */
interface RowRange {
  readonly start: number;
  readonly end: number;
}

/**
 * Where a row breaks: at the last space when the row has content before it, otherwise between
 * graphemes. The space at a word break is dropped.
 */
function breakRows(tokens: readonly Segment[], limit: number): RowRange[] {
  const rows: RowRange[] = [];
  let rowStart = 0;
  let width = 0;
  let lastSpace = -1;
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token === undefined || token.kind !== "char") continue;
    if (width + token.width <= limit || token.width === 0) {
      width += token.width;
      if (token.text === " ") lastSpace = index;
      continue;
    }
    if (token.text === " ") {
      rows.push({ start: rowStart, end: index });
      rowStart = index + 1;
      width = 0;
    } else if (lastSpace >= rowStart && widthOf(tokens, rowStart, lastSpace) > 0) {
      rows.push({ start: rowStart, end: lastSpace });
      rowStart = lastSpace + 1;
      // Rescan the carried word from its start: it may itself be wider than a row.
      index = lastSpace;
      width = 0;
    } else {
      // A character wider than the whole row (2 cells at width 1) stays on an empty row.
      if (width > 0) {
        rows.push({ start: rowStart, end: index });
        rowStart = index;
      }
      width = token.width;
    }
    lastSpace = -1;
  }
  rows.push({ start: rowStart, end: tokens.length });
  return rows;
}

function widthOf(tokens: readonly Segment[], start: number, end: number): number {
  let width = 0;
  for (const token of tokens.slice(start, end)) if (token.kind === "char") width += token.width;
  return width;
}

/**
 * Folds one token into the SGR styles in effect: a reset empties them, a closing code (22, 23, 27,
 * 39, 49) drops the codes it ends, and any other SGR is added once. The list stays as short as the
 * styles actually open, however many styled spans a line holds.
 */
function applyStyle(active: readonly Segment[], token: Segment): readonly Segment[] {
  const match = token.kind === "escape" ? SGR.exec(token.text) : null;
  if (!match) return active;
  const code = Number.parseInt((match[1] ?? "").split(";")[0] || "0", 10);
  if (code === 0) return [];
  const group = sgrGroup(code);
  const kept = active.filter((open) => open.text !== token.text && (!CLOSING.has(code) || groupOf(open) !== group));
  return CLOSING.has(code) ? kept : [...kept, token];
}

const groupOf = (token: Segment): string | undefined => {
  const match = SGR.exec(token.text);
  return sgrGroup(Number.parseInt((match?.[1] ?? "").split(";")[0] || "0", 10));
};

/** The styles in effect at the start of each row and at its end, in one forward pass. */
function stylesAtRows(tokens: readonly Segment[], ranges: readonly RowRange[]): { readonly start: readonly Segment[]; readonly end: readonly Segment[] }[] {
  let active: readonly Segment[] = [];
  let at = 0;
  const advanceTo = (index: number): readonly Segment[] => {
    for (; at < index; at += 1) {
      const token = tokens[at];
      if (token !== undefined) active = applyStyle(active, token);
    }
    return active;
  };
  return ranges.map((range) => ({ start: advanceTo(range.start), end: advanceTo(range.end) }));
}

const offsetAt = (tokens: readonly Segment[], index: number, length: number): number => tokens[index]?.start ?? length;

/** Rebuilds one row: replayed styles, the row's slice, and a reset if a style is still open. */
function buildRow(line: SafeText, tokens: readonly Segment[], range: RowRange, styles: { readonly start: readonly Segment[]; readonly end: readonly Segment[] }, last: boolean): SafeText {
  const replay = styles.start.map((token) => safeSlice(line, token.start, token.start + token.text.length));
  const body = safeSlice(line, offsetAt(tokens, range.start, line.length), offsetAt(tokens, range.end, line.length));
  const open = !last && styles.end.length > 0;
  return joinSafe([...replay, body, ...(open ? [SGR_RESET] : [])]);
}

function wrapLine(line: SafeText, limit: number): SafeText[] {
  const tokens = segment(line);
  const ranges = breakRows(tokens, limit);
  if (ranges.length === 1) return [line];
  const styles = stylesAtRows(tokens, ranges);
  return ranges.map((range, index) => buildRow(line, tokens, range, styles[index] ?? { start: [], end: [] }, index === ranges.length - 1));
}

/**
 * Hard rows by cells, never dropping a token: a row ends only when the next character does not
 * fit. Every row but the last is full, except where a wide character did not fit the last cell.
 */
function breakCells(tokens: readonly Segment[], limit: number): RowRange[] {
  const rows: RowRange[] = [];
  let rowStart = 0;
  let width = 0;
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token === undefined || token.kind !== "char") continue;
    if (width > 0 && width + token.width > limit) {
      rows.push({ start: rowStart, end: index });
      rowStart = index;
      width = 0;
    }
    width += token.width;
  }
  rows.push({ start: rowStart, end: tokens.length });
  return rows;
}

/** A row of `wrapExact`: the row itself, then the gap mark for every cell it leaves empty. */
function exactRow(row: SafeText, limit: number, last: boolean, gap: SafeText): SafeText {
  const missing = last ? 0 : limit - textWidth(row);
  return missing > 0 ? joinSafe([row, ...Array.from({ length: missing }, () => gap)]) : row;
}

/**
 * Wraps text losslessly for box bodies (§7.4: a command is never cut and must read back exactly):
 * splits on `\n`, expands tabs, then breaks between graphemes only, keeping every space, so the
 * rows of a line concatenate back to it. A cell left empty at a row's end (a wide character did
 * not fit) gets `gap`, a one-cell mark that is not a space, so `a 日` and `a日` never look alike.
 */
export function wrapExact(text: SafeText, width: number, gap: SafeText): SafeText[] {
  const limit = Math.max(1, Math.floor(width));
  return splitLines(expandTabs(text)).flatMap((line) => {
    const tokens = segment(line);
    const ranges = breakCells(tokens, limit);
    if (ranges.length === 1) return [line];
    const styles = stylesAtRows(tokens, ranges);
    return ranges.map((range, index) => {
      const last = index === ranges.length - 1;
      return exactRow(buildRow(line, tokens, range, styles[index] ?? { start: [], end: [] }, last), limit, last, gap);
    });
  });
}

/**
 * Wraps text to rows of at most `width` cells: splits on `\n`, expands tabs to two spaces, breaks
 * at spaces when it can and between graphemes otherwise. A wide character never splits; one wider
 * than the whole row (a 2-cell character at width 1) gets a row of its own.
 */
export function wrapText(text: SafeText, width: number): SafeText[] {
  const limit = Math.max(1, Math.floor(width));
  return splitLines(expandTabs(text)).flatMap((line) => wrapLine(line, limit));
}

/** One line cut to at most `width` cells from the right, ending in the theme's ellipsis. */
export function truncateCells(text: SafeText, width: number, theme: Theme): SafeText {
  const limit = Math.max(0, Math.floor(width));
  if (textWidth(text) <= limit) return text;
  const ellipsis = theme.glyph.ellipsis;
  const mark = textWidth(ellipsis) <= limit ? ellipsis : safeSlice(ellipsis, 0, 0);
  const budget = limit - textWidth(mark);
  const tokens = segment(text);
  let used = 0;
  let cut = 0;
  for (const token of tokens) {
    if (token.kind === "char" && used + token.width > budget) break;
    if (token.kind === "char") used += token.width;
    cut = token.start + token.text.length;
  }
  const styled = tokens.some((token) => token.kind === "escape" && token.start < cut);
  return joinSafe([safeSlice(text, 0, cut), mark, ...(styled ? [SGR_RESET] : [])]);
}

/** Pads with spaces on the right to exactly `width` cells (longer text is returned as is). */
export function padCells(text: SafeText, width: number): SafeText {
  const missing = width - textWidth(text);
  return missing > 0 ? joinSafe([text, spaces(missing)]) : text;
}
