import { createKeyDecoder } from "./keys.js";
import { control, themeOptions } from "./theme.js";
/**
 * The raw terminal under the rich screen (spec §7.1): raw mode, bracketed paste, a hidden
 * hardware cursor (the editor draws its own), key events, debounced resize, and the only write
 * path. `write` takes SafeText only; the control sequences it needs are SafeText minted in
 * theme.ts from constants and numbers. A raw string is a compile error and a cast is caught by the
 * SafeText scan, so untrusted text can only reach the terminal through the S1 sanitizers.
 */
export { control };
export const RESIZE_DEBOUNCE_MS = 100;
const DEFAULT_COLUMNS = 80;
const DEFAULT_ROWS = 24;
const positive = (value, fallback) => value !== undefined && Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
/** Runs every step even if one throws, then rethrows the first error. */
function runAll(steps) {
    let first;
    for (const step of steps) {
        try {
            step();
        }
        catch (error) {
            first ??= error;
        }
    }
    if (first !== undefined)
        throw first;
}
/** A list of handlers; `add` returns the unsubscribe function. */
function handlerList() {
    let list = [];
    return {
        add(handler) {
            list = [...list, handler];
            return () => {
                list = list.filter((h) => h !== handler);
            };
        },
        all: () => list,
    };
}
/** Runs `fire` once, `ms` after the last `trigger`. */
function debounce(fire, ms) {
    let timer;
    const cancel = () => {
        if (timer !== undefined)
            clearTimeout(timer);
        timer = undefined;
    };
    return {
        trigger() {
            cancel();
            timer = setTimeout(() => {
                timer = undefined;
                fire();
            }, ms);
        },
        cancel,
    };
}
export function createTerminal(options) {
    const { input, output } = options;
    const decoder = createKeyDecoder();
    const keyHandlers = handlerList();
    const batchHandlers = handlerList();
    const resizeHandlers = handlerList();
    let started = false;
    const columns = () => positive(output.columns, DEFAULT_COLUMNS);
    const write = (parts) => {
        const text = parts.join("");
        if (text !== "")
            output.write(text);
    };
    const onData = (chunk) => {
        const events = decoder.push(chunk);
        if (events.length === 0)
            return;
        for (const handler of batchHandlers.all())
            handler(events);
        for (const event of events)
            for (const handler of keyHandlers.all())
                handler(event);
    };
    const resize = debounce(() => {
        const width = columns();
        for (const handler of resizeHandlers.all())
            handler(width);
    }, RESIZE_DEBOUNCE_MS);
    const onResizeEvent = () => resize.trigger();
    const onExit = () => stop();
    function start() {
        if (started)
            return;
        started = true;
        input.setRawMode?.(true);
        input.on("data", onData);
        input.resume();
        output.on("resize", onResizeEvent);
        process.on("exit", onExit);
        write([control.pasteOn, control.cursorHide]);
    }
    function stop() {
        if (!started)
            return;
        started = false;
        resize.cancel();
        decoder.reset();
        runAll([
            () => process.off("exit", onExit),
            () => output.off("resize", onResizeEvent),
            () => input.off("data", onData),
            () => write([control.syncEnd, control.pasteOff, control.cursorShow]),
            () => input.setRawMode?.(false),
            () => input.pause(),
        ]);
    }
    return {
        columns,
        rows: () => positive(output.rows, DEFAULT_ROWS),
        start,
        stop,
        write,
        onKey: keyHandlers.add,
        onKeys: batchHandlers.add,
        onResize: resizeHandlers.add,
        themeOptions: (mode) => themeOptions({ env: options.env, platform: options.platform, isTTY: output.isTTY === true, mode }),
    };
}
