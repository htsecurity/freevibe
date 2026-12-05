import { EMPTY_SAFE, joinSafe } from "../lib/safe-text.js";
import { stripTerminal } from "../lib/sanitize.js";
import { createEditor, editorKey, renderEditor } from "./editor.js";
import { createLiveRegion } from "./live-region.js";
import { EMPTY_LIVE } from "./screen.js";
import { openSelect, renderSelect, selectEvents } from "./select-list.js";
import { createTheme, spaces } from "./theme.js";
import { truncateCells, wrapText } from "./wrap.js";
export function createRichScreen(terminal) {
    const theme = createTheme(terminal.themeOptions("rich"));
    const region = createLiveRegion(terminal);
    const interrupts = new Set();
    const resizes = new Set();
    let active;
    let live = EMPTY_LIVE;
    let spinner;
    let frame = 0;
    let running = false;
    function redraw() {
        if (!running)
            return;
        if (active) {
            region.update(active.lines());
            return;
        }
        const width = terminal.columns() - 1;
        const stream = live.stream.flatMap((line) => wrapText(line, width));
        const status = live.status ?? EMPTY_SAFE;
        const animation = theme.spinner[frame % theme.spinner.length] ?? EMPTY_SAFE;
        const statusLine = live.spinning ? joinSafe([animation, spaces(1), status]) : status;
        region.update([
            ...stream.slice(-6),
            ...(statusLine ? [statusLine] : []),
            ...live.popup.slice(-8),
            ...live.footer,
        ]);
    }
    function spinnerForLive() {
        if (!running || !live.spinning) {
            if (spinner)
                clearInterval(spinner);
            spinner = undefined;
        }
        else if (!spinner) {
            spinner = setInterval(() => { frame += 1; redraw(); }, 90);
            spinner.unref();
        }
    }
    terminal.onKeys((events) => {
        if (active)
            active.keys(events);
        else
            for (const key of events) {
                if (key.type === "key" && (key.name === "escape" || (key.ctrl && key.name === "c"))) {
                    for (const interrupt of interrupts)
                        interrupt();
                }
            }
    });
    terminal.onResize((columns) => {
        for (const listener of resizes)
            listener(columns);
        redraw();
        region.resize();
    });
    function start() {
        if (running)
            return;
        try {
            terminal.start();
            running = true;
            redraw();
            spinnerForLive();
        }
        catch (error) {
            terminal.stop();
            throw error;
        }
    }
    function stop() {
        running = false;
        active?.cancel();
        spinnerForLive();
        try {
            region.clear();
        }
        finally {
            terminal.stop();
        }
    }
    function chooseFitted(place) {
        return new Promise((resolve) => {
            const opened = performance.now();
            const width = () => terminal.columns() - 1;
            const render = (prompt, state) => renderSelect(prompt, state, { theme, width: width() });
            const pick = () => place((prompt) => region.fits(render(prompt, openSelect(prompt, opened))));
            const first = pick();
            let state = openSelect(first.prompt, opened);
            let current = first.prompt;
            let moved = false;
            let movedBody = false;
            const finish = (value) => { active = undefined; redraw(); resolve(value); };
            active = {
                cancel: () => finish(current.cancelValue),
                keys(events) {
                    const next = selectEvents(current, state, events, performance.now());
                    state = next.state;
                    if (next.chosen)
                        finish(next.chosen.value);
                    else
                        redraw();
                },
                lines() {
                    const placed = pick();
                    current = placed.prompt;
                    if (!moved && placed.scrollback.length > 0) {
                        moved = true;
                        region.clear();
                        region.commit(placed.scrollback);
                    }
                    const full = render(current, state);
                    if (region.fits(full))
                        return full;
                    const compact = { ...current, body: [], hint: undefined };
                    const reduced = render(compact, state);
                    if (!movedBody) {
                        movedBody = true;
                        region.clear();
                        region.commit(full);
                    }
                    if (region.fits(reduced))
                        return reduced;
                    const selected = current.options[state.index]?.label ?? current.title;
                    return [truncateCells(selected, Math.max(1, width()), theme)];
                },
            };
            redraw();
            region.flush();
        });
    }
    const screen = {
        kind: "rich",
        columns: terminal.columns,
        start,
        stop,
        commit: (lines) => region.commit(lines),
        setLive(state) {
            live = state;
            spinnerForLive();
            redraw();
        },
        readInput(options) {
            return new Promise((resolve) => {
                let editor = createEditor(options.history);
                let candidates = [];
                active = {
                    cancel() { active = undefined; resolve({ kind: "exit" }); },
                    keys(events) {
                        for (const event of events) {
                            const step = editorKey(editor, event, { now: performance.now(), complete: options.complete });
                            editor = step.state;
                            candidates = step.effect?.kind === "candidates" ? step.effect.completion.candidates.map((item) => item.label) : [];
                            if (step.effect?.kind === "exit" || step.effect?.kind === "submit") {
                                active = undefined;
                                resolve(step.effect);
                                break;
                            }
                            if (step.effect?.kind === "shift-tab")
                                options.onShiftTab?.();
                            if (step.effect?.kind === "redraw")
                                region.repaint();
                            if (event.type === "paste")
                                break;
                        }
                        redraw();
                    },
                    lines: () => [
                        ...candidates.slice(0, 8),
                        ...renderEditor(editor, { placeholder: options.placeholder, width: terminal.columns() - 1, theme }).lines,
                        ...live.footer,
                    ],
                };
                redraw();
            });
        },
        choose: (prompt) => chooseFitted(() => ({ prompt, scrollback: [] })),
        chooseFitted,
        readLine(prompt, options) {
            return new Promise((resolve) => {
                let editor = createEditor();
                const finish = (text) => { active = undefined; redraw(); resolve(text); };
                active = {
                    cancel: () => finish(),
                    keys(events) {
                        for (const event of events) {
                            const step = editorKey(editor, event, { now: performance.now() });
                            editor = step.state;
                            if (step.effect?.kind === "escape" || step.effect?.kind === "exit" || (event.type === "key" && event.ctrl && event.name === "c"))
                                return finish();
                            if (step.effect?.kind === "submit")
                                return finish(step.effect.text.split("\n", 1)[0]);
                            if (event.type === "paste")
                                break;
                        }
                        redraw();
                    },
                    lines: () => [prompt, ...(options?.secret ? [stripTerminal("*".repeat(editor.text.length))] : renderEditor(editor, { placeholder: EMPTY_SAFE, width: terminal.columns() - 1, theme, maxRows: 1 }).lines)],
                };
                redraw();
            });
        },
        async suspend() { stop(); },
        resume: start,
        onInterrupt(handler) { interrupts.add(handler); return () => { interrupts.delete(handler); }; },
        onResize(handler) { resizes.add(handler); return () => { resizes.delete(handler); }; },
    };
    return screen;
}
