import { control } from "../tui/theme.js";
import { createLiveRegion } from "../tui/live-region.js";
import { arenaBoardLines, boardModel } from "../app/views/arena-board.js";
import { createPlainPrinter } from "../app/views/arena-plain.js";
/** About 8 redraws a second: smooth counters without flooding a slow terminal. */
export const BOARD_FPS = 8;
const DEFAULT_COLUMNS = 80;
const DEFAULT_ROWS = 24;
export function writeLines(stream, lines) {
    if (lines.length > 0)
        stream.write(`${lines.join("\n")}\n`);
}
export function viewContextFor(io, theme, columns) {
    return { theme, width: Math.max(20, columns - 1), now: io.now(), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone };
}
const columnsOf = (stream) => (stream.columns !== undefined && stream.columns > 0 ? stream.columns : DEFAULT_COLUMNS);
/** A pipe has no width: print wide rather than cut figures and paths. */
const PIPE_COLUMNS = 160;
/** The width to lay out printed (not redrawn) text for. */
export function printColumns(stream) {
    if (stream.columns !== undefined && stream.columns > 0)
        return stream.columns;
    return stream.isTTY === true ? DEFAULT_COLUMNS : PIPE_COLUMNS;
}
const rowsOf = (stream) => (stream.rows !== undefined && stream.rows > 0 ? stream.rows : DEFAULT_ROWS);
/** The board, drawn in the live region (synchronized output, erase-and-redraw of its own rows only). */
export function attachBoard(handle, io, theme) {
    const stream = io.stdout;
    const output = { columns: () => columnsOf(stream), rows: () => rowsOf(stream), write: (parts) => { stream.write(parts.join("")); } };
    const region = createLiveRegion(output, { maxFramesPerSecond: BOARD_FPS });
    let frame = 0;
    let stopping = false;
    const lines = () => arenaBoardLines(boardModel(handle.snapshot(), stopping), viewContextFor(io, theme, columnsOf(stream)), { frame, rows: rowsOf(stream) });
    const draw = () => {
        frame += 1;
        region.update(lines());
    };
    const showCursor = () => { stream.write(control.cursorShow); };
    const onResize = () => region.resize();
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
export function attachPlain(handle, io, theme) {
    const printer = createPlainPrinter(handle.snapshot().startedAt, theme);
    const unsubscribe = handle.subscribe((event) => writeLines(io.stdout, printer.lines(event, io.now())));
    return { stopping: () => undefined, finish: unsubscribe };
}
/** Every arena event as one JSON line (stdout carries nothing else). */
export function attachJson(handle, io) {
    const unsubscribe = handle.subscribe((event) => { io.stdout.write(`${JSON.stringify(event)}\n`); });
    return { stopping: () => undefined, finish: unsubscribe };
}
