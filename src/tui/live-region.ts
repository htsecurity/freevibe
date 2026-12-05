import { uiFormat, type SafeText } from "../lib/safe-text.js";
import type { OutputPart } from "./terminal.js";
import { control, expandTabs } from "./theme.js";
import { rowsAt } from "./width.js";
import { splitLines, wrapText } from "./wrap.js";

/**
 * The one redrawn block under the native scrollback (spec §7.1, rich mode). Lines go in as
 * SafeText; committed lines are printed once above the block and stay in the scrollback.
 *
 * - Every live line is pre-wrapped to `columns − 1` cells, so the terminal never auto-wraps it.
 * - After drawing, the cursor rests at column 0 of the empty row under the block. Reflowing
 *   terminals then wrap and unwrap the block's rows predictably on resize, and nothing is drawn
 *   on the cursor's own row (some terminals truncate that row instead of reflowing it).
 * - A redraw moves up by the rows last drawn **recomputed at the current width**, erases with
 *   `CSI J` and draws, all inside synchronized output (`CSI ?2026h/l`), at most 30 times a second.
 * - The block is capped to `rows − 1` rows, so cursor-up can always reach its first row. A taller
 *   block keeps its bottom rows under an engine-made marker, `! N filas de arriba no caben: agranda
 *   la terminal`, so a cut is never silent on screen; enlarging the terminal (`resize()`) redraws
 *   it whole. `fits(lines)` says before drawing whether a block fits, and `rowsDropped()` says how
 *   many rows the last draw left out (the marker's row included). A permission prompt that does
 *   not fit must still print its command into the scrollback first (§7.4).
 */

export interface Clock {
  now(): number;
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface LiveOutput {
  columns(): number;
  rows(): number;
  write(parts: readonly OutputPart[]): void;
}

export interface LiveRegionOptions {
  readonly clock?: Clock;
  /** Redraw ceiling (default 30 per second). `commit`, `flush` and `resize` draw at once. */
  readonly maxFramesPerSecond?: number;
}

export interface LiveRegion {
  /** Replaces the block's lines; drawn now or at the next allowed frame. */
  update(lines: readonly SafeText[]): void;
  /** Draws a pending update now. */
  flush(): void;
  /** Prints lines once above the block (into the scrollback), then redraws the block under them. */
  commit(lines: readonly SafeText[]): void;
  /** Erases the block and forgets it (before handing the terminal to another flow). */
  clear(): void;
  /** Call after the terminal was resized (debounced): erases at the new width and redraws. */
  resize(): void;
  /** Ctrl+L: clears the screen and draws the block at the top; the scrollback is kept. */
  repaint(): void;
  /** Rows the block took when last drawn. */
  rowsDrawn(): number;
  /** Rows of the block the last draw left out (under the marker) because it was taller than `rows − 1`. */
  rowsDropped(): number;
  /** Whether these lines would be drawn whole at the current size (no top rows dropped). */
  fits(lines: readonly SafeText[]): boolean;
  dispose(): void;
}

const systemClock: Clock = {
  now: () => performance.now(),
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

const DEFAULT_FPS = 30;

/** Each committed or live row is written followed by CR LF. */
const rowsWithNewlines = (rows: readonly SafeText[]): OutputPart[] => rows.flatMap((row) => [row, control.newline]);

/** One row (at most `width` cells) telling the user that `count` rows above are not shown. */
function overflowMarker(count: number, width: number): SafeText {
  const text = uiFormat({ en: "! {n} rows above do not fit: enlarge the terminal", es: "! {n} filas de arriba no caben: agranda la terminal" }, { n: count });
  return wrapText(text, width)[0] ?? text;
}

/**
 * The block's rows at the current size: wrapped to `columns − 1`, capped to `rows − 1`. A block
 * that does not fit keeps its bottom rows under a one-row marker that counts every row left out
 * (the marker's own row included), so a cut block is never silent on screen.
 */
function layoutRows(output: LiveOutput, lines: readonly SafeText[]): { readonly rows: SafeText[]; readonly dropped: number } {
  const width = output.columns() - 1;
  const all = lines.flatMap((line) => wrapText(line, width));
  const cap = Math.max(1, output.rows() - 1);
  if (all.length <= cap) return { rows: all, dropped: 0 };
  const kept = all.slice(all.length - (cap - 1));
  const dropped = all.length - kept.length;
  return { rows: [overflowMarker(dropped, width), ...kept], dropped };
}

/** Moves to the block's first row (recomputed at the current width) and erases down. */
function eraseBlock(output: LiveOutput, drawn: readonly SafeText[]): OutputPart[] {
  if (drawn.length === 0) return [];
  const columns = output.columns();
  const up = drawn.reduce((total, row) => total + rowsAt(row, columns), 0);
  return [control.up(up), control.carriageReturn, control.eraseDown];
}

const sameRows = (a: readonly SafeText[], b: readonly SafeText[]): boolean => a.length === b.length && a.every((row, i) => row === b[i]);

export function createLiveRegion(output: LiveOutput, options: LiveRegionOptions = {}): LiveRegion {
  const clock = options.clock ?? systemClock;
  const interval = 1_000 / (options.maxFramesPerSecond ?? DEFAULT_FPS);
  let frame: readonly SafeText[] = [];
  let drawn: readonly SafeText[] = [];
  let dropped = 0;
  let drawnColumns = 0;
  let lastDrawAt = Number.NEGATIVE_INFINITY;
  let timer: unknown;

  const cancelTimer = (): void => {
    if (timer !== undefined) clock.clearTimeout(timer);
    timer = undefined;
  };
  /** Writes `parts` in one synchronized frame and records `rows` as the block on screen. */
  const show = (parts: readonly OutputPart[], layout: { readonly rows: SafeText[]; readonly dropped: number }): void => {
    output.write([control.syncStart, ...parts, ...rowsWithNewlines(layout.rows), control.syncEnd]);
    drawn = layout.rows;
    dropped = layout.dropped;
    drawnColumns = output.columns();
    lastDrawAt = clock.now();
  };
  const draw = (above: readonly SafeText[], force: boolean): void => {
    cancelTimer();
    const layout = layoutRows(output, frame);
    if (!force && above.length === 0 && drawnColumns === output.columns() && sameRows(layout.rows, drawn)) return;
    const committed = above.flatMap((line) => splitLines(expandTabs(line)));
    show([...eraseBlock(output, drawn), ...rowsWithNewlines(committed)], layout);
  };

  return {
    update(lines) {
      frame = [...lines];
      if (timer !== undefined) return;
      const wait = lastDrawAt + interval - clock.now();
      if (wait <= 0) draw([], false);
      else timer = clock.setTimeout(() => draw([], false), wait);
    },
    flush: () => draw([], false),
    commit: (lines) => draw(lines, true),
    clear() {
      cancelTimer();
      if (drawn.length > 0) output.write([control.syncStart, ...eraseBlock(output, drawn), control.syncEnd]);
      frame = [];
      drawn = [];
      dropped = 0;
    },
    resize: () => draw([], true),
    repaint() {
      cancelTimer();
      show([control.clearScreen], layoutRows(output, frame));
    },
    rowsDrawn: () => drawn.length,
    rowsDropped: () => dropped,
    fits: (lines) => layoutRows(output, lines).dropped === 0,
    dispose: cancelTimer,
  };
}
