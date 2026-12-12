/**
 * Screen.cancelPrompt (S3-R1-02): the TUI closes a card whose broker prompt was settled elsewhere. It
 * closes an open choice or one-line prompt with its cancel value, and leaves the input box alone.
 */
import { EventEmitter } from "node:events";
import { PassThrough, Writable } from "node:stream";
import { describe, expect, it } from "vitest";
import { ui } from "../src/lib/safe-text.js";
import { createLineScreen } from "../src/tui/line-screen.js";
import { createRichScreen } from "../src/tui/rich-screen.js";
import type { ChoicePrompt, Screen } from "../src/tui/screen.js";
import { createTerminal } from "../src/tui/terminal.js";

class FakeInput extends EventEmitter {
  raw = false;
  setRawMode(raw: boolean): void { this.raw = raw; }
  resume(): void { /* fixture */ }
  pause(): void { /* fixture */ }
}

class FakeOutput extends EventEmitter {
  text = "";
  columns = 100;
  rows = 30;
  isTTY = true;
  write(text: string): void { this.text += text; }
}

const prompt: ChoicePrompt<"yes" | "no"> = {
  title: ui({ en: "Run it?", es: "¿Ejecutar?" }), body: [],
  options: [{ value: "yes", label: ui({ en: "Yes", es: "Sí" }) }, { value: "no", label: ui({ en: "No", es: "No" }) }],
  initialIndex: 0, cancelValue: "no", tone: "normal",
};

const pending = <T>(promise: Promise<T>): Promise<T | "pending"> => Promise.race([promise, new Promise<"pending">((resolve) => setTimeout(() => resolve("pending"), 30))]);

function screens(): ReadonlyArray<readonly [string, () => Screen]> {
  return [
    ["rich", () => createRichScreen(createTerminal({ input: new FakeInput(), output: new FakeOutput(), env: {}, platform: process.platform }))],
    ["line", () => createLineScreen(new PassThrough(), new Writable({ write(_chunk: Buffer, _encoding, done) { done(); } }))],
  ];
}

describe.each(screens())("%s screen", (_name, make) => {
  it("closes an open choice with its cancel value", async () => {
    const screen = make();
    screen.start();
    const choice = screen.choose(prompt);
    expect(await pending(choice)).toBe("pending");
    screen.cancelPrompt?.();
    await expect(choice).resolves.toBe("no");
    screen.stop();
  });

  it("closes an open one-line prompt with undefined", async () => {
    const screen = make();
    screen.start();
    const note = screen.readLine(ui({ en: "Note", es: "Nota" }));
    screen.cancelPrompt?.();
    await expect(note).resolves.toBeUndefined();
    screen.stop();
  });

  it("leaves the input box open", async () => {
    const screen = make();
    screen.start();
    const input = screen.readInput({ placeholder: ui({ en: "Task", es: "Tarea" }), history: [] });
    screen.cancelPrompt?.();
    expect(await pending(input)).toBe("pending");
    screen.stop();
  });
});

it("accepts a blank optional key on Enter, independently of cancellation", async () => {
  const input = new FakeInput();
  const screen = createRichScreen(createTerminal({ input, output: new FakeOutput(), env: {}, platform: process.platform }));
  screen.start();
  try {
    const value = screen.readLine(ui({ en: "Optional key", es: "Clave opcional" }), { secret: true, allowEmpty: true });
    input.emit("data", Buffer.from("\r"));
    await expect(pending(value)).resolves.toBe("");
  } finally { screen.stop(); }
});
