import { uiFormat } from "../lib/safe-text.js";
import { control, expandTabs } from "./theme.js";
import { rowsAt } from "./width.js";
import { splitLines, wrapText } from "./wrap.js";
const systemClock = {
    now: () => performance.now(),
    setTimeout: (callback, ms) => setTimeout(callback, ms),
    clearTimeout: (handle) => clearTimeout(handle),
};
const DEFAULT_FPS = 30;
/** Each committed or live row is written followed by CR LF. */
const rowsWithNewlines = (rows) => rows.flatMap((row) => [row, control.newline]);
/** One row (at most `width` cells) telling the user that `count` rows above are not shown. */
function overflowMarker(count, width) {
    const text = uiFormat({ en: "! {n} rows above do not fit: enlarge the terminal", es: "! {n} filas de arriba no caben: agranda la terminal" }, { n: count });
    return wrapText(text, width)[0] ?? text;
}
/**
 * The block's rows at the current size: wrapped to `columns − 1`, capped to `rows − 1`. A block
 * that does not fit keeps its bottom rows under a one-row marker that counts every row left out
 * (the marker's own row included), so a cut block is never silent on screen.
 */
function layoutRows(output, lines) {
    const width = output.columns() - 1;
    const all = lines.flatMap((line) => wrapText(line, width));
    const cap = Math.max(1, output.rows() - 1);
    if (all.length <= cap)
        return { rows: all, dropped: 0 };
    const kept = all.slice(all.length - (cap - 1));
    const dropped = all.length - kept.length;
    return { rows: [overflowMarker(dropped, width), ...kept], dropped };
}
/** Moves to the block's first row (recomputed at the current width) and erases down. */
function eraseBlock(output, drawn) {
    if (drawn.length === 0)
        return [];
    const columns = output.columns();
    const up = drawn.reduce((total, row) => total + rowsAt(row, columns), 0);
    return [control.up(up), control.carriageReturn, control.eraseDown];
}
const sameRows = (a, b) => a.length === b.length && a.every((row, i) => row === b[i]);
export function createLiveRegion(output, options = {}) {
    const clock = options.clock ?? systemClock;
    const interval = 1_000 / (options.maxFramesPerSecond ?? DEFAULT_FPS);
    let frame = [];
    let drawn = [];
    let dropped = 0;
    let drawnColumns = 0;
    let lastDrawAt = Number.NEGATIVE_INFINITY;
    let timer;
    const cancelTimer = () => {
        if (timer !== undefined)
            clock.clearTimeout(timer);
        timer = undefined;
    };
    /** Writes `parts` in one synchronized frame and records `rows` as the block on screen. */
    const show = (parts, layout) => {
        output.write([control.syncStart, ...parts, ...rowsWithNewlines(layout.rows), control.syncEnd]);
        drawn = layout.rows;
        dropped = layout.dropped;
        drawnColumns = output.columns();
        lastDrawAt = clock.now();
    };
    const draw = (above, force) => {
        cancelTimer();
        const layout = layoutRows(output, frame);
        if (!force && above.length === 0 && drawnColumns === output.columns() && sameRows(layout.rows, drawn))
            return;
        const committed = above.flatMap((line) => splitLines(expandTabs(line)));
        show([...eraseBlock(output, drawn), ...rowsWithNewlines(committed)], layout);
    };
    return {
        update(lines) {
            frame = [...lines];
            if (timer !== undefined)
                return;
            const wait = lastDrawAt + interval - clock.now();
            if (wait <= 0)
                draw([], false);
            else
                timer = clock.setTimeout(() => draw([], false), wait);
        },
        flush: () => draw([], false),
        commit: (lines) => draw(lines, true),
        clear() {
            cancelTimer();
            if (drawn.length > 0)
                output.write([control.syncStart, ...eraseBlock(output, drawn), control.syncEnd]);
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
