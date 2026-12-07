import { EventEmitter } from "node:events";
import { PassThrough, Writable } from "node:stream";
import { describe, expect, it } from "vitest";
import { setLang } from "../src/lib/lang.js";
import { ui } from "../src/lib/safe-text.js";
import { stripTerminal } from "../src/lib/sanitize.js";
import { createLineScreen } from "../src/tui/line-screen.js";
import { createRichScreen } from "../src/tui/rich-screen.js";
import { EMPTY_LIVE } from "../src/tui/screen.js";
import { createTerminal } from "../src/tui/terminal.js";

const prompt = ui({ en: "Project task", es: "Tarea del proyecto" });

class FakeTerminalInput extends EventEmitter {
  raw = false;
  setRawMode(raw: boolean): void { this.raw = raw; }
  resume(): void { /* fixture */ }
  pause(): void { /* fixture */ }
}

class FakeTerminalOutput extends EventEmitter {
  text = "";
  columns = 48;
  rows = 8;
  isTTY = true;
  write(text: string): void { this.text += text; }
}

describe("terminal app screens", () => {
  it("restores terminal mode for wizards and afterwards", async () => {
    const input = new FakeTerminalInput();
    const output = new FakeTerminalOutput();
    const screen = createRichScreen(createTerminal({ input, output, env: {}, platform: process.platform }));
    screen.start();
    expect(input.raw).toBe(true);
    expect(input.listenerCount("data")).toBe(1);
    await screen.suspend();
    expect(input.raw).toBe(false);
    expect(input.listenerCount("data")).toBe(0);
    expect(output.text).toContain("\x1b[?2004l");
    screen.resume();
    const result = screen.readInput({ placeholder: prompt, history: [] });
    input.emit("data", "\x1b[200~hello\nworld\x1b[201~");
    input.emit("data", "\r");
    await expect(result).resolves.toEqual({ kind: "submit", text: "hello\nworld" });
    screen.stop();
    expect(input.raw).toBe(false);
    expect(output.text).toContain("\x1b[?25h");
  });

  it("keeps line input usable without terminal escapes", async () => {
    const input = new PassThrough();
    let rendered = "";
    const output = new Writable({ write(chunk, _encoding, done) { rendered += String(chunk); done(); } });
    const screen = createLineScreen(input, output);
    screen.start();
    const result = screen.readInput({ placeholder: prompt, history: [] });
    input.write("a task\n");
    await expect(result).resolves.toEqual({ kind: "submit", text: "a task" });
    expect(rendered).not.toContain("\x1b");
    await screen.suspend();
    expect(input.listenerCount("data")).toBe(0);
    screen.stop();
    input.destroy();
  });

  describe("type-ahead while a turn runs", () => {
    const options = { placeholder: prompt, history: [] };
    const open = (rows = 24) => {
      const input = new FakeTerminalInput();
      const output = new FakeTerminalOutput();
      output.rows = rows;
      const screen = createRichScreen(createTerminal({ input, output, env: {}, platform: process.platform }));
      screen.start();
      return { input, output, screen };
    };

    it("queues while streaming, leaves modal keys to the modal and preserves a draft", async () => {
      const { input, screen } = open();
      const messages: string[] = [];
      try {
        screen.setLive({ ...EMPTY_LIVE, stream: [ui({ en: "Streaming reply", es: "Respuesta en curso" })] });
        const finish = screen.startQueuedInput?.(options, (text) => messages.push(text));
        input.emit("data", "first\rsecond\rpartial");
        expect(messages).toEqual(["first", "second"]);
        const choice = screen.choose({ title: prompt, body: [], options: [{ label: prompt, value: true }], initialIndex: 0, cancelValue: false, tone: "normal" });
        input.emit("data", "1");
        await expect(choice).resolves.toBe(true);
        finish?.();
        const result = screen.readInput(options);
        input.emit("data", " draft\r");
        await expect(result).resolves.toEqual({ kind: "submit", text: "partial draft" });
        expect(messages).toEqual(["first", "second"]);
      } finally { screen.stop(); }
    });

    it("Esc and Ctrl+C still interrupt the turn", () => {
      const { input, screen } = open();
      let interrupted = 0;
      const off = screen.onInterrupt(() => { interrupted += 1; });
      try {
        const finish = screen.startQueuedInput?.(options, () => undefined);
        input.emit("data", "abc");
        input.emit("data", "\x1b");
        input.emit("data", "\x03");
        expect(interrupted).toBe(2);
        finish?.();
      } finally { off(); screen.stop(); }
    });

    it("shows the queued messages faint under the spinner and the draft in the composer, even on a short terminal", async () => {
      setLang("es");
      const { input, output, screen } = open(8);
      try {
        screen.setLive({ ...EMPTY_LIVE, status: ui({ en: "thinking…", es: "pensando…" }), spinning: true, queue: [stripTerminal("arregla los tests")] });
        const finish = screen.startQueuedInput?.(options, () => undefined);
        input.emit("data", "luego el README");
        await new Promise((resolve) => setTimeout(resolve, 60));
        const shown = stripTerminal(output.text);
        expect(shown).toContain("› en cola: arregla los tests");
        expect(shown).toContain("luego el README");
        finish?.();
      } finally { screen.stop(); }
    });

    it("queues slash commands as text and lets Ctrl+T through to the app", () => {
      const { input, screen } = open();
      const messages: string[] = [];
      const keys: string[] = [];
      try {
        const finish = screen.startQueuedInput?.({ ...options, onKey: (key) => key.type === "key" && key.ctrl && key.name === "t" && keys.push("ctrl+t") > 0 }, (text) => messages.push(text));
        input.emit("data", "\x14/estado\r");
        expect(keys).toEqual(["ctrl+t"]);
        expect(messages).toEqual(["/estado"]);
        finish?.();
      } finally { screen.stop(); }
    });

    it("a permission prompt's key guard drops type-ahead keys that arrive right after it opens", async () => {
      const { input, screen } = open();
      const messages: string[] = [];
      try {
        const finish = screen.startQueuedInput?.(options, (text) => messages.push(text));
        input.emit("data", "next step");
        const choice = screen.choose({ title: prompt, body: [], options: [{ label: prompt, value: "allow" }, { label: prompt, value: "deny" }], initialIndex: 0, cancelValue: "deny", tone: "danger", keyGuardMs: 250 });
        input.emit("data", "\r");
        await new Promise((resolve) => setTimeout(resolve, 300));
        input.emit("data", "\x1b");
        await expect(choice).resolves.toBe("deny");
        expect(messages).toEqual([]);
        finish?.();
      } finally { screen.stop(); }
    });

    it("closing it with an empty composer leaves no draft behind", async () => {
      const { input, screen } = open();
      try {
        const finish = screen.startQueuedInput?.(options, () => undefined);
        input.emit("data", "sent\r");
        finish?.();
        const result = screen.readInput(options);
        input.emit("data", "next\r");
        await expect(result).resolves.toEqual({ kind: "submit", text: "next" });
      } finally { screen.stop(); }
    });
  });
});

describe("rich input box: held type-ahead", () => {
  it("opens with the held messages, then the unsent composer draft, ready to edit", async () => {
    const input = new FakeTerminalInput();
    const output = new FakeTerminalOutput();
    const screen = createRichScreen(createTerminal({ input, output, env: {}, platform: process.platform }));
    screen.start();
    try {
      const options = { placeholder: prompt, history: [] };
      const finish = screen.startQueuedInput?.(options, () => undefined);
      input.emit("data", "half typed");
      finish?.();
      const result = screen.readInput({ ...options, initialText: "now remove the old files" });
      input.emit("data", " more\r");
      await expect(result).resolves.toEqual({ kind: "submit", text: "now remove the old files\nhalf typed more" });
    } finally { screen.stop(); }
  });
});
