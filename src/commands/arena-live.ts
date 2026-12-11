/**
 * The three ways `freevibe arena` follows a run while it works: the live board redrawn in place about 8
 * times a second (a terminal), one line per event (--plain, pipes, FREEVIBE_TUI=plain) or one JSON line per
 * arena event (--json). Each one attaches to the handle and returns how to mark "stopping" and how to end.
 */
import type { ArenaEvent, ArenaHandle } from "../arena/types.js";
import type { SafeText } from "../lib/safe-text.js";
import { control, type Theme } from "../tui/theme.js";
import { createLiveRegion, type LiveOutput } from "../tui/live-region.js";
import { arenaBoardLines, boardModel } from "../app/views/arena-board.js";
import { createPlainPrinter } from "../app/views/arena-plain.js";
import type { ViewContext } from "../app/views/format.js";
import type { ArenaIo, ArenaStream } from "./arena-io.js";

/** About 8 redraws a second: smooth counters without flooding a slow terminal. */
export const BOARD_FPS = 8;
const DEFAULT_COLUMNS = 80;
const DEFAULT_ROWS = 24;

export interface LiveView {
  /** The user pressed Ctrl+C: the board says the lanes are winding down. */
  readonly stopping: () => void;
  /** The run is done: draw the last frame (it stays on screen), detach and restore the terminal. */
  readonly finish: () => void;
}

export function writeLines(stream: ArenaStream, lines: readonly SafeText[]): void {
  if (lines.length > 0) stream.write(`${lines.join("\n")}\n`);
}

export function viewContextFor(io: Pick<ArenaIo, "now">, theme: Theme, columns: number): ViewContext {
  return { theme, width: Math.max(20, columns - 1), now: io.now(), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone };
}

const columnsOf = (stream: ArenaStream): number => (stream.columns !== undefined && stream.columns > 0 ? stream.columns : DEFAULT_COLUMNS);
/** A pipe has no width: print wide rather than cut figures and paths. */
const PIPE_COLUMNS = 160;

/** The width to lay out printed (not redrawn) text for. */
export function printColumns(stream: ArenaStream): number {
  if (stream.columns !== undefined && stream.columns > 0) return stream.columns;
  return stream.isTTY === true ? DEFAULT_COLUMNS : PIPE_COLUMNS;
}
const rowsOf = (stream: ArenaStream): number => (stream.rows !== undefined && stream.rows > 0 ? stream.rows : DEFAULT_ROWS);

/** The board, drawn in the live region (synchronized output, erase-and-redraw of its own rows only). */
export function attachBoard(handle: ArenaHandle, io: ArenaIo, theme: Theme): LiveView {
  const stream = io.stdout;
  const output: LiveOutput = { columns: () => columnsOf(stream), rows: () => rowsOf(stream), write: (parts) => { stream.write(parts.join("")); } };
  const region = createLiveRegion(output, { maxFramesPerSecond: BOARD_FPS });
  let frame = 0;
  let stopping = false;
  const lines = (): readonly SafeText[] => arenaBoardLines(boardModel(handle.snapshot(), stopping), viewContextFor(io, theme, columnsOf(stream)), { frame, rows: rowsOf(stream) });
  const draw = (): void => {
    frame += 1;
    region.update(lines());
  };
  const showCursor = (): void => { stream.write(control.cursorShow); };
  const onResize = (): void => region.resize();
  stream.write(control.cursorHide);
  process.once("exit", showCursor);
  stream.on?.("resize", onResize);
  draw();
  const timer = setInterval(draw, Math.round(1_000 / BOARD_FPS));
  return {
    stopping: () => {
      stopping = true;
      draw();
    },
    finish: () => {
      clearInterval(timer);
      stream.off?.("resize", onResize);
      region.update(lines());
      region.flush();
      region.dispose();
      showCursor();
      process.off("exit", showCursor);
    },
  };
}

/** One line per meaningful event. */
export function attachPlain(handle: ArenaHandle, io: ArenaIo, theme: Theme): LiveView {
  const printer = createPlainPrinter(handle.snapshot().startedAt, theme);
  const unsubscribe = handle.subscribe((event) => writeLines(io.stdout, printer.lines(event, io.now())));
  return { stopping: () => undefined, finish: unsubscribe };
}

/** Every arena event as one JSON line (stdout carries nothing else). */
export function attachJson(handle: ArenaHandle, io: ArenaIo): LiveView {
  const unsubscribe = handle.subscribe((event: ArenaEvent) => { io.stdout.write(`${JSON.stringify(event)}\n`); });
  return { stopping: () => undefined, finish: unsubscribe };
}
