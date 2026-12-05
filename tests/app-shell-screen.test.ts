import { EventEmitter } from "node:events";
import { PassThrough, Writable } from "node:stream";
import { describe, expect, it } from "vitest";
import { ui } from "../src/lib/safe-text.js";
import { createLineScreen } from "../src/tui/line-screen.js";
import { createRichScreen } from "../src/tui/rich-screen.js";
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
});
