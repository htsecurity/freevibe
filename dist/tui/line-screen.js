import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { EMPTY_LIVE } from "./screen.js";
import { joinSafe, ui, uiFormat } from "../lib/safe-text.js";
import { stripTerminal } from "../lib/sanitize.js";
import { control, spaces } from "./theme.js";
/** A waiting status is printed again, with its new elapsed time, at most this often while nothing else changes. */
export const PROGRESS_REPEAT_MS = 10_000;
/** No two progress lines closer than this, whatever changed: a screen reader reads every one aloud. */
export const PROGRESS_MIN_GAP_MS = 3_000;
const HINT_SEPARATOR = " · ";
/** An option's second line starts under its label ("  1. " is five cells). */
const DETAIL_INDENT = 5;
/** The status without its numbers ("waiting for kilo · 12 s" and "· 27 s" are the same phase). */
const phaseOf = (status) => status.replace(/\d+/gu, "");
/** A part of a rich-mode hint about keys line mode answers differently: arrows, Enter, Esc, "1-3". */
const RICH_KEYS = /[↑↓]|\bEnter\b|\bEsc\b|^\d+-\d+/u;
/**
 * The help under a numbered list, in words that are true in line mode: the answer is a typed number, not
 * arrows. Of the prompt's own hint, the parts that name an extra letter ("d diff", "r refresh") and the
 * parts that are not about keys ("change it later with /lang") are kept.
 */
function lineHint(prompt, canEscape) {
    const number = prompt.keyGuardMs === undefined
        ? uiFormat({ en: "Type the number and press Enter (Enter alone = {n})", es: "Escribe el número y pulsa Enter (solo Enter = {n})" }, { n: prompt.initialIndex + 1 })
        : ui({ en: "Type the number and press Enter", es: "Escribe el número y pulsa Enter" });
    const keys = Object.keys(prompt.extraKeys ?? {});
    const parts = (prompt.hint ?? "").split(HINT_SEPARATOR).map((part) => part.trim()).filter((part) => part !== "");
    const isLetter = (part) => keys.some((key) => part.startsWith(`${key} `));
    const letters = parts.filter(isLetter).map((part) => stripTerminal(part));
    const notes = parts.filter((part) => !isLetter(part) && !RICH_KEYS.test(part)).map((part) => stripTerminal(part));
    const separator = ui({ en: " · ", es: " · " });
    return [
        joinSafe([number, ...(canEscape ? [ui({ en: "Esc cancels", es: "Esc cancela" })] : []), ...notes], separator),
        ...(letters.length > 0 ? [uiFormat({ en: "Or type a letter and press Enter: {letters}", es: "O escribe una letra y pulsa Enter: {letters}" }, { letters: joinSafe(letters, separator) })] : []),
    ];
}
export function createLineScreen(input = process.stdin, output = process.stdout, options = {}) {
    const now = options.now ?? (() => performance.now());
    const interrupts = new Set();
    const resizes = new Set();
    const canEdit = input.isTTY === true && output.isTTY === true && typeof input.setRawMode === "function" && process.env.TERM !== "dumb";
    let rl;
    let active;
    let live = EMPTY_LIVE;
    let shownFooter;
    let progressPhase;
    let progressAt = Number.NEGATIVE_INFINITY;
    let secret = false;
    let pasting = false;
    let inputEnded = false;
    let pasteEnded = false;
    const editorOutput = new Writable({ write(chunk, _encoding, done) { if (!secret)
            output.write(chunk); done(); } });
    const write = (value) => { output.write(value); };
    const printed = (value) => { output.write(`${value}\n`); };
    const columns = () => output.columns ?? 80;
    const resized = () => { for (const listener of resizes)
        listener(columns()); };
    const keypress = (_text, key) => {
        if (key.name === "paste-start") {
            pasting = true;
            pasteEnded = false;
        }
        else if (key.name === "paste-end") {
            pasting = false;
            pasteEnded = true;
            // Reject any fake Submit after a forged paste-end in the same input batch.
            queueMicrotask(() => { pasteEnded = false; });
        }
        else if (key.name === "escape") {
            if (active)
                active.interrupt();
            else
                for (const listener of interrupts)
                    listener();
        }
    };
    /**
     * Line mode cannot redraw a status, so it prints it: once when a wait starts or its phase changes, and
     * again with the new elapsed time while the same wait goes on. Never while a question is open.
     */
    function progress(state) {
        if (!state.spinning || state.status === undefined) {
            progressPhase = undefined;
            return;
        }
        if (active)
            return;
        const phase = phaseOf(state.status);
        const gap = now() - progressAt;
        if (gap < (phase === progressPhase ? PROGRESS_REPEAT_MS : PROGRESS_MIN_GAP_MS))
            return;
        progressPhase = phase;
        progressAt = now();
        printed(state.status);
    }
    function stop() {
        const current = rl;
        rl = undefined;
        output.off("resize", resized);
        if (current && canEdit) {
            input.off("keypress", keypress);
            write(control.pasteOff);
            write(control.cursorShow);
        }
        current?.close();
        pasting = false;
        pasteEnded = false;
        input.pause();
    }
    function start() {
        if (rl || inputEnded)
            return;
        const current = createInterface({ input, output: editorOutput, terminal: canEdit, escapeCodeTimeout: 50, historySize: 0 });
        rl = current;
        output.on("resize", resized);
        if (canEdit) {
            input.prependListener("keypress", keypress);
            write(control.pasteOn);
        }
        current.on("line", (value) => active?.line(value));
        current.on("SIGINT", () => {
            if (active)
                active.interrupt();
            else
                for (const listener of interrupts)
                    listener();
        });
        current.once("close", () => {
            active?.close();
            if (rl === current) {
                inputEnded = true;
                stop();
            }
        });
    }
    function read(label, install, muted = false) {
        return new Promise((resolve) => {
            if (!rl)
                start();
            const finish = (value) => {
                active = undefined;
                if (secret)
                    printed(ui({ en: "", es: "" }));
                secret = false;
                resolve(value);
            };
            active = install(finish);
            if (!rl) {
                active?.close();
                return;
            }
            secret = muted;
            write(label);
        });
    }
    const screen = {
        kind: "line",
        columns,
        start,
        stop,
        commit: (lines) => { for (const line of lines)
            printed(line); },
        setLive(state) { live = state; progress(state); },
        readInput(options) {
            // The status line is printed when it says something new, not before every prompt.
            const footer = live.footer.join("\n");
            if (footer !== shownFooter)
                screen.commit(live.footer);
            shownFooter = footer;
            let continued = "";
            let lastCancel = Number.NEGATIVE_INFINITY;
            let previous;
            let pasteBurstUntil = 0;
            let timer;
            const clearDelay = () => {
                if (timer)
                    clearTimeout(timer);
                timer = undefined;
            };
            return read(joinSafe([options.placeholder, ui({ en: "> ", es: "> " })]), (finish) => ({
                line(value) {
                    if (pasting || pasteEnded) {
                        continued += `${value}\n`;
                        return;
                    }
                    if (value.endsWith("\\")) {
                        continued += `${value.slice(0, -1)}\n`;
                        write(ui({ en: "  ", es: "  " }));
                        return;
                    }
                    if (!input.isTTY) {
                        finish({ kind: "submit", text: continued + value });
                        return;
                    }
                    const now = performance.now();
                    if (timer || now < pasteBurstUntil) {
                        clearDelay();
                        if (previous !== undefined)
                            continued += `${previous}\n`;
                        continued += `${value}\n`;
                        previous = undefined;
                        pasteBurstUntil = now + 25;
                        return;
                    }
                    previous = value;
                    timer = setTimeout(() => {
                        clearDelay();
                        finish({ kind: "submit", text: continued + value });
                    }, 25);
                },
                interrupt() {
                    const now = performance.now();
                    clearDelay();
                    if (now - lastCancel < 1_500)
                        finish({ kind: "exit" });
                    else {
                        continued = "";
                        lastCancel = now;
                    }
                },
                close() { clearDelay(); finish({ kind: "exit" }); },
            }));
        },
        choose(prompt) {
            const marker = ui({ en: "Choose: ", es: "Elige: " });
            // Enter alone picks the default, except on guarded prompts (permissions), which need the number.
            const defaultIndex = prompt.keyGuardMs === undefined ? prompt.initialIndex : -1;
            screen.commit([prompt.title, ...prompt.body, ...prompt.options.flatMap((option, index) => [
                    index === defaultIndex
                        ? uiFormat({ en: "  {n}. {label} (default)", es: "  {n}. {label} (por defecto)" }, { n: index + 1, label: option.label })
                        : uiFormat({ en: "  {n}. {label}", es: "  {n}. {label}" }, { n: index + 1, label: option.label }),
                    ...(option.detail !== undefined ? [joinSafe([spaces(DETAIL_INDENT), option.detail])] : []),
                ]), ...lineHint(prompt, canEdit)]);
            const started = performance.now();
            return read(marker, (finish) => ({
                line(value) {
                    if (pasting || pasteEnded || performance.now() - started < (prompt.keyGuardMs ?? 0)) {
                        write(marker);
                        return;
                    }
                    const word = value.trim();
                    const extra = prompt.extraKeys?.[word];
                    const choice = word === "" && prompt.keyGuardMs === undefined ? prompt.options[prompt.initialIndex] : /^[1-9]\d*$/.test(word) ? prompt.options[Number(word) - 1] : undefined;
                    if (extra !== undefined)
                        finish(extra);
                    else if (choice)
                        finish(choice.value);
                    else
                        write(marker);
                },
                // Esc or Ctrl+C: end the "Choose:" line, so what is printed next starts on its own line.
                interrupt() { printed(ui({ en: "", es: "" })); finish(prompt.cancelValue); },
                close() { finish(prompt.cancelValue); },
                prompt: true,
            }));
        },
        readLine(prompt, options) {
            const marker = joinSafe([prompt, stripTerminal(" ")]);
            return read(marker, (finish) => ({ line: (value) => { if (!pasting && !pasteEnded)
                    finish(value); }, interrupt: () => finish(undefined), close: () => finish(undefined), prompt: true }), options?.secret);
        },
        async suspend() { stop(); },
        resume: start,
        cancelPrompt() {
            if (!active?.prompt)
                return;
            // The prompt was settled elsewhere: end the half-typed line so the next output starts on its own.
            printed(ui({ en: "", es: "" }));
            active.close();
        },
        onInterrupt(handler) { interrupts.add(handler); return () => { interrupts.delete(handler); }; },
        onResize(handler) { resizes.add(handler); return () => { resizes.delete(handler); }; },
    };
    return screen;
}
