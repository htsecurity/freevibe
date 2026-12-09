import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { EMPTY_LIVE } from "./screen.js";
import { joinSafe, ui, uiFormat } from "../lib/safe-text.js";
import { stripTerminal } from "../lib/sanitize.js";
import { control } from "./theme.js";
export function createLineScreen(input = process.stdin, output = process.stdout) {
    const interrupts = new Set();
    const resizes = new Set();
    const canEdit = input.isTTY === true && output.isTTY === true && typeof input.setRawMode === "function" && process.env.TERM !== "dumb";
    let rl;
    let active;
    let live = EMPTY_LIVE;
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
        setLive(state) { live = state; },
        readInput(options) {
            screen.commit(live.footer);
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
            screen.commit([prompt.title, ...prompt.body, ...prompt.options.flatMap((option, index) => [
                    uiFormat({ en: "  {n}. {label}", es: "  {n}. {label}" }, { n: index + 1, label: option.label }),
                    ...(option.detail !== undefined ? [option.detail] : []),
                ]), ...(prompt.hint ? [prompt.hint] : [])]);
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
                interrupt() { finish(prompt.cancelValue); },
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
