import { TYPING_KEY_GUARD_MS, TYPING_PAUSE_MS } from "../agent/service/prompt-guard.js";
import { EMPTY_SAFE, joinSafe, ui, uiFormat } from "../lib/safe-text.js";
import { stripTerminal } from "../lib/sanitize.js";
import { createEditor, editorKey, EXIT_WINDOW_MS, renderEditor } from "./editor.js";
import { createLiveRegion } from "./live-region.js";
import { EMPTY_LIVE } from "./screen.js";
import { openSelect, renderSelect, renderSelectView, selectEvents } from "./select-list.js";
import { openSearchSelect, renderSearchSelect, searchSelectKey } from "./search-select.js";
import { createTheme, rule, spaces } from "./theme.js";
import { textWidth } from "./width.js";
import { truncateCells, wrapText } from "./wrap.js";
/** Rows the command palette shows before a "+N more" line: room for the twelve basic commands. */
const PALETTE_ROWS = 12;
/** Queued messages shown under the status line before a "+N more" line. */
const QUEUE_ROWS = 3;
/** Editor rows of the background composer while a turn runs. */
const BACKGROUND_EDITOR_ROWS = 2;
export function createRichScreen(terminal) {
    const theme = createTheme(terminal.themeOptions("rich"));
    const region = createLiveRegion(terminal);
    const interrupts = new Set();
    const resizes = new Set();
    let active;
    /** The type-ahead composer while a turn runs; any modal (`active`) takes the keys first. */
    let background;
    /** An unsent type-ahead draft, picked up by the next readInput. */
    let queuedDraft;
    /** When the type-ahead composer last got a key (performance.now ms). */
    let lastTypedAt = Number.NEGATIVE_INFINITY;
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
        const width = Math.max(10, terminal.columns() - 1);
        const stream = live.stream.flatMap((line) => wrapText(line, width));
        const status = live.status ?? EMPTY_SAFE;
        const animation = theme.style.accent(theme.spinner[frame % theme.spinner.length] ?? EMPTY_SAFE);
        const statusLine = live.spinning ? joinSafe([spaces(2), animation, spaces(1), theme.style.muted(status)]) : status ? joinSafe([spaces(2), theme.style.muted(status)]) : EMPTY_SAFE;
        const hasFooter = live.footer.length > 0;
        const composer = background?.lines() ?? [];
        region.update([
            ...stream.slice(-6),
            ...(statusLine ? [EMPTY_SAFE, statusLine] : []),
            ...queueLines(width),
            ...live.popup.slice(-8),
            ...(composer.length > 0 ? composer : hasFooter ? [rule(width, theme), ...live.footer] : []),
        ]);
    }
    /** "› en cola: …" for each message typed while the turn runs, faint, one row each. */
    function queueLines(width) {
        const queue = live.queue ?? [];
        const shown = queue.slice(0, QUEUE_ROWS).map((text) => truncateCells(joinSafe([spaces(2), theme.style.dim(uiFormat({ en: "› queued: {t}", es: "› en cola: {t}" }, { t: text }))]), width, theme));
        const hidden = queue.length - shown.length;
        return hidden > 0 ? [...shown, joinSafe([spaces(4), theme.style.dim(uiFormat({ en: "+{n} more", es: "+{n} más" }, { n: hidden }))])] : shown;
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
    const interruptAll = () => { for (const interrupt of interrupts)
        interrupt(); };
    terminal.onKeys((events) => {
        if (active) {
            const modal = active;
            const now = performance.now();
            modal.keys(events);
            // Letters that reach a modal mid-turn and leave it open are a message being typed, so a prompt
            // opened next is guarded too. The key that answered the modal is not typing: counting it opened
            // the next permission prompt of the same step unarmed (integration F2).
            if (background && active === modal && events.some((event) => event.type === "text"))
                lastTypedAt = now;
        }
        else if (background) {
            lastTypedAt = performance.now();
            background.keys(events);
        }
        else
            for (const key of events) {
                if (key.type === "key" && (key.name === "escape" || (key.ctrl && key.name === "c")))
                    interruptAll();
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
        background = undefined;
        spinnerForLive();
        try {
            region.clear();
        }
        finally {
            terminal.stop();
        }
    }
    /** The user is typing ahead: the composer holds text or got a key moments ago. */
    function typingAhead(now) {
        return background !== undefined && (background.draft().text !== "" || now - lastTypedAt < TYPING_PAUSE_MS);
    }
    /**
     * A guarded prompt (permission prompts set keyGuardMs) that opens while the user types ahead gets a
     * longer guard and opens unarmed: typed keys can't answer it (review HIGH, select-list.ts).
     */
    function guardTyping(prompt, typing) {
        if (!typing || prompt.keyGuardMs === undefined)
            return prompt;
        return { ...prompt, keyGuardMs: Math.max(prompt.keyGuardMs, TYPING_KEY_GUARD_MS) };
    }
    /** An unarmed prompt says how to answer it. */
    function withTypingHint(prompt, state) {
        if (state.armed)
            return prompt;
        return { ...prompt, hint: ui({ en: "You were typing: press ↑↓ to choose, then Enter · Esc = No", es: "Estabas escribiendo: pulsa ↑↓ para elegir y luego Enter · Esc = No" }) };
    }
    function chooseFitted(place) {
        return new Promise((resolve) => {
            const opened = performance.now();
            const typing = typingAhead(opened);
            const guarded = (placed) => ({ ...placed, prompt: guardTyping(placed.prompt, typing) });
            const unarmed = (prompt) => typing && prompt.keyGuardMs !== undefined;
            const width = () => terminal.columns() - 1;
            const render = (prompt, state) => renderSelect(withTypingHint(prompt, state), state, { theme, width: width() });
            const view = (prompt, at) => renderSelectView(withTypingHint(prompt, at), at, { theme, width: width(), maxRows: Math.max(1, Math.min(terminal.rows() - 1, prompt.maxRows ?? Number.POSITIVE_INFINITY)) });
            const bodyBox = (prompt) => renderSelect({ ...prompt, options: [], hint: undefined }, openSelect(prompt, opened), { theme, width: width() });
            const pick = () => guarded(place((prompt) => {
                const shown = guardTyping(prompt, typing);
                return region.fits(render(shown, openSelect(shown, opened, { unarmed: unarmed(shown) })));
            }));
            const first = pick();
            let state = openSelect(first.prompt, opened, { unarmed: unarmed(first.prompt) });
            let current = first.prompt;
            let moved = false;
            let movedBody = false;
            const finish = (value) => { active = undefined; redraw(); resolve(value); };
            active = {
                prompt: true,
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
                    // A guarded prompt (a permission) never hides an option while its body could move out instead,
                    // and it ignores maxRows: it is always drawn whole when it fits.
                    const guardedPrompt = current.keyGuardMs !== undefined;
                    const short = guardedPrompt || current.maxRows === undefined || full.length <= current.maxRows;
                    if (short && region.fits(full))
                        return full;
                    // A picker taller than the terminal (or than its maxRows) is windowed in place: title, highlighted option and hint stay.
                    const windowed = guardedPrompt ? undefined : view(current, state);
                    if (windowed && region.fits(windowed.lines)) {
                        state = { ...state, scroll: windowed.scroll };
                        return windowed.lines;
                    }
                    // The body alone is too tall: it goes once to the scrollback, as text, and the card keeps its options.
                    if (!movedBody) {
                        movedBody = true;
                        region.clear();
                        region.commit(guardedPrompt ? full : bodyBox(current));
                    }
                    const compact = view({ ...current, body: [] }, state);
                    state = { ...state, scroll: compact.scroll };
                    return compact.lines;
                },
            };
            redraw();
            region.flush();
        });
    }
    /** The first editor state: held messages (options.initialText), then the type-ahead draft left by the last turn. */
    function composerEditor(options) {
        const draft = queuedDraft;
        queuedDraft = undefined;
        const held = options.initialText ?? "";
        const base = draft ?? createEditor(options.history);
        const lead = held !== "" && base.text !== "" ? `${held}\n` : held;
        return { ...base, text: lead + base.text, cursor: lead.length + (draft ? base.cursor : 0), history: options.history, historyIndex: options.history.length, draft: "" };
    }
    function openComposer(options, handlers) {
        let editor = composerEditor(options);
        let completion;
        let paletteIndex = 0;
        let paletteDismissed = false;
        // True once the user moves the highlight with an arrow key; any edit resets it.
        let paletteNavigated = false;
        // A foreground composer ignores keys after it submitted or exited.
        let done = false;
        const refreshPalette = () => {
            if (paletteDismissed || !options.complete) {
                completion = undefined;
                return;
            }
            const isSlash = /^\/[^\s/]*$/u.test(editor.text.slice(0, editor.cursor)) && !editor.text.includes(" ");
            const isFile = /(?:^|\s)@[^\s"]*$/u.test(editor.text.slice(0, editor.cursor));
            paletteIndex = 0;
            paletteNavigated = false;
            if (!isSlash && !isFile) {
                completion = undefined;
                return;
            }
            completion = options.complete(editor.text, editor.cursor);
            if (!completion || completion.candidates.length === 0)
                completion = undefined;
        };
        // Which row Enter would run: the highlighted one after arrow keys, else a lone safe candidate.
        // Without either, Enter on a slash palette submits exactly what was typed.
        const enterPick = (current) => {
            if (current.kind !== "slash")
                return current.candidates[paletteIndex];
            if (paletteNavigated)
                return current.candidates[paletteIndex];
            const typed = editor.text.trim().toLowerCase();
            const exact = current.candidates.find((candidate) => candidate.insert.toLowerCase() === typed);
            if (exact)
                return exact;
            const [only] = current.candidates;
            return current.candidates.length === 1 && only?.autoPick === true ? only : undefined;
        };
        const renderPalette = (width) => {
            if (!completion || completion.candidates.length === 0)
                return [];
            const visible = completion.candidates.slice(0, PALETTE_ROWS);
            const nameCol = Math.min(20, Math.max(10, ...visible.map((c) => textWidth(c.label) + 2)));
            const marked = enterPick(completion);
            const hidden = completion.candidates.length - visible.length;
            const hint = completion.basicOnly === true
                ? ui({ en: "Type to search every command · /help all", es: "Escribe para buscar entre todos · /ayuda todo" })
                : hidden > 0 ? uiFormat({ en: "+{n} more · keep typing", es: "+{n} más · sigue escribiendo" }, { n: hidden }) : undefined;
            const more = hint === undefined ? [] : [truncateCells(joinSafe([spaces(3), theme.style.dim(hint)]), width, theme)];
            return [...visible.map((item) => {
                    const selected = item === marked;
                    const mark = selected ? theme.style.accent(theme.glyph.prompt) : spaces(1);
                    const pad = spaces(Math.max(1, nameCol - textWidth(item.label)));
                    const cmd = selected ? theme.style.accent(theme.style.bold(item.label)) : theme.style.cyan(item.label);
                    const detail = item.detail ? theme.style.dim(item.detail) : EMPTY_SAFE;
                    return truncateCells(joinSafe([spaces(1), mark, spaces(1), cmd, pad, detail]), width, theme);
                }), ...more];
        };
        /** Hands a finished message over: the foreground composer stops, the background one starts afresh. */
        const submit = (text) => {
            completion = undefined;
            paletteIndex = 0;
            if (handlers.background)
                editor = createEditor(options.history);
            else
                done = true;
            handlers.submit(text);
        };
        /** The palette's keys; true when the key was used. */
        const paletteKey = (event) => {
            if (!completion || completion.candidates.length === 0 || event.type !== "key")
                return false;
            const maxIdx = Math.min(PALETTE_ROWS - 1, completion.candidates.length - 1);
            if (event.name === "down" || (event.ctrl && event.name === "n")) {
                // The first press only reveals the highlight on row 0 when nothing was marked yet.
                paletteIndex = !paletteNavigated && completion.kind === "slash" && enterPick(completion) === undefined ? 0 : paletteIndex >= maxIdx ? 0 : paletteIndex + 1;
                paletteNavigated = true;
                return true;
            }
            if (event.name === "up" || (event.ctrl && event.name === "p")) {
                paletteIndex = paletteIndex <= 0 ? maxIdx : paletteIndex - 1;
                paletteNavigated = true;
                return true;
            }
            if (event.name === "escape") {
                paletteDismissed = true;
                completion = undefined;
                return true;
            }
            if (event.name !== "tab" && !(event.name === "enter" && !event.alt && !event.shift))
                return false;
            const picked = event.name === "tab" ? completion.candidates[paletteIndex] : enterPick(completion);
            if (!picked)
                return false;
            const replaced = editor.text.slice(0, completion.start) + picked.insert + editor.text.slice(completion.end);
            if (event.name === "enter" && picked.insert.startsWith("/")) {
                submit(replaced);
                return true;
            }
            editor = { ...editor, text: replaced, cursor: completion.start + picked.insert.length };
            completion = undefined;
            paletteIndex = 0;
            return true;
        };
        /** After a first Ctrl+C at the prompt, while a second one would quit: the footer says so. */
        const exitArmed = () => handlers.background === undefined && !done && editor.text === "" && editor.lastCtrlCAt !== undefined && performance.now() - editor.lastCtrlCAt <= EXIT_WINDOW_MS;
        const exitHint = () => joinSafe([spaces(1), theme.style.warning(ui({ en: "Press Ctrl+C again to quit", es: "Pulsa Ctrl+C otra vez para salir" }))]);
        /** Background only: Esc and Ctrl+C stop the turn instead of editing. */
        const interrupts = (event) => handlers.background !== undefined && event.type === "key" && (event.name === "escape" || (event.ctrl && event.name === "c"));
        const key = (event) => {
            if (options.onKey?.(event))
                return "next";
            if (interrupts(event)) {
                completion = undefined;
                handlers.background?.interrupt();
                return "next";
            }
            if (paletteKey(event))
                return done ? "stop" : "next";
            paletteDismissed = false;
            const step = editorKey(editor, event, { now: performance.now(), complete: options.complete });
            editor = step.state;
            if (step.effect?.kind === "submit") {
                submit(step.effect.text);
                return done ? "stop" : "next";
            }
            if (step.effect?.kind === "exit" && !handlers.background) {
                done = true;
                handlers.exit?.();
                return "stop";
            }
            if (step.effect?.kind === "exit-armed" && !handlers.background) {
                // The hint in lines() lasts as long as a second Ctrl+C would quit; this redraw takes it away.
                const timer = setTimeout(redraw, EXIT_WINDOW_MS + 1);
                timer.unref();
            }
            if (step.effect?.kind === "shift-tab")
                options.onShiftTab?.();
            if (step.effect?.kind === "redraw")
                region.repaint();
            if (event.type === "paste")
                return "stop";
            refreshPalette();
            return "next";
        };
        return {
            keys(events) {
                for (const event of events) {
                    if (done || key(event) === "stop")
                        break;
                }
            },
            lines: () => {
                const width = Math.max(10, terminal.columns() - 1);
                const divider = rule(width, theme);
                const maxRows = handlers.background ? BACKGROUND_EDITOR_ROWS : undefined;
                const editorLines = renderEditor(editor, { placeholder: options.placeholder, width, theme, ...(maxRows ? { maxRows } : {}) }).lines;
                const palette = renderPalette(width);
                if (palette.length > 0)
                    return [divider, ...editorLines, divider, ...palette];
                return [divider, ...editorLines, divider, ...(exitArmed() ? [exitHint()] : live.footer)];
            },
            draft: () => editor,
        };
    }
    const screen = {
        kind: "rich",
        columns: terminal.columns,
        start,
        stop,
        commit: (lines) => region.commit(lines),
        clear() { if (running)
            region.repaint(); },
        setLive(state) {
            live = state;
            spinnerForLive();
            redraw();
        },
        readInput(options) {
            return new Promise((resolve) => {
                const composer = openComposer(options, {
                    submit: (text) => { active = undefined; resolve({ kind: "submit", text }); },
                    exit: () => { active = undefined; resolve({ kind: "exit" }); },
                });
                active = {
                    cancel() { active = undefined; resolve({ kind: "exit" }); },
                    keys(events) { composer.keys(events); redraw(); },
                    lines: () => composer.lines(),
                };
                redraw();
            });
        },
        startQueuedInput(options, onSubmit) {
            const opened = openComposer(options, { submit: onSubmit, background: { interrupt: interruptAll } });
            const composer = { ...opened, keys(events) { opened.keys(events); redraw(); } };
            background = composer;
            redraw();
            return () => {
                if (background !== composer)
                    return;
                background = undefined;
                const draft = composer.draft();
                queuedDraft = draft.text === "" ? undefined : draft;
                redraw();
            };
        },
        choose: (prompt) => chooseFitted(() => ({ prompt, scrollback: [] })),
        chooseFitted,
        searchChoose(prompt) {
            return new Promise((resolve) => {
                let state = openSearchSelect(prompt.initialQuery);
                const finish = (value) => { active = undefined; redraw(); resolve(value); };
                const visibleCount = () => Math.max(4, Math.min(prompt.maxVisible ?? 12, terminal.rows() - 8));
                active = {
                    cancel: () => finish(prompt.cancelValue),
                    keys(events) {
                        for (const event of events) {
                            const step = searchSelectKey(prompt, state, event, visibleCount());
                            state = step.state;
                            if (step.chosen) {
                                finish(step.chosen.value);
                                return;
                            }
                        }
                        redraw();
                    },
                    lines: () => renderSearchSelect(prompt, state, {
                        width: Math.max(24, terminal.columns() - 1),
                        maxRows: Math.max(10, terminal.rows() - 2),
                        theme,
                    }),
                };
                redraw();
                region.flush();
            });
        },
        readLine(prompt, options) {
            return new Promise((resolve) => {
                let editor = createEditor();
                const finish = (text) => { active = undefined; redraw(); resolve(text); };
                active = {
                    prompt: true,
                    cancel: () => finish(),
                    keys(events) {
                        for (const event of events) {
                            const step = editorKey(editor, event, { now: performance.now() });
                            editor = step.state;
                            if (step.effect?.kind === "escape" || step.effect?.kind === "exit" || (event.type === "key" && event.ctrl && event.name === "c"))
                                return finish();
                            if (options?.allowEmpty && editor.text === "" && event.type === "key" && event.name === "enter" && !event.ctrl && !event.alt && !event.shift)
                                return finish("");
                            if (step.effect?.kind === "submit")
                                return finish(step.effect.text.split("\n", 1)[0]);
                            if (event.type === "paste")
                                break;
                        }
                        redraw();
                    },
                    lines: () => {
                        const width = Math.max(10, terminal.columns() - 1);
                        const divider = rule(width, theme);
                        const inputRow = options?.secret
                            ? [joinSafe([theme.style.accent(theme.glyph.prompt), spaces(1), stripTerminal("•".repeat(editor.text.length)), theme.style.cursor(spaces(1))])]
                            : renderEditor(editor, { placeholder: EMPTY_SAFE, width, theme, maxRows: 1 }).lines;
                        return [divider, joinSafe([spaces(1), theme.style.bold(prompt)]), ...inputRow, divider];
                    },
                };
                redraw();
            });
        },
        async suspend() { stop(); },
        resume: start,
        cancelPrompt() { if (active?.prompt)
            active.cancel(); },
        onInterrupt(handler) { interrupts.add(handler); return () => { interrupts.delete(handler); }; },
        onResize(handler) { resizes.add(handler); return () => { resizes.delete(handler); }; },
    };
    return screen;
}
