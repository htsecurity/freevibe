import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stripTerminal } from "../src/lib/sanitize.js";
import type { KeyEvent } from "../src/tui/keys.js";
import { control, createTerminal } from "../src/tui/terminal.js";
import { BrandChecker, loadProgram } from "./helpers/brand-check.js";
import { createFakeTty } from "./helpers/fake-tty.js";

const REPO = fileURLToPath(new URL("..", import.meta.url));
const PROGRAM_TIMEOUT_MS = 60_000;
const RESTORE = "\x1b[?2026l\x1b[?2004l\x1b[?25h";

describe("terminal", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("starts raw with bracketed paste on and the cursor hidden, and stop() restores all of it", () => {
    const { input, output } = createFakeTty();
    const terminal = createTerminal({ input, output, env: {}, platform: "linux" });
    terminal.start();
    terminal.start();
    expect(input.rawCalls).toEqual([true]);
    expect(output.text()).toBe("\x1b[?2004h\x1b[?25l");
    output.clear();
    terminal.stop();
    terminal.stop();
    expect(input.rawCalls).toEqual([true, false]);
    expect(output.text()).toBe("\x1b[?2026l\x1b[?2004l\x1b[?25h");
  });

  it("restores the terminal when the process exits without stop()", () => {
    const { input, output } = createFakeTty();
    const before = process.listeners("exit");
    const terminal = createTerminal({ input, output, env: {}, platform: "linux" });
    terminal.start();
    const added = process.listeners("exit").filter((listener) => !before.includes(listener));
    expect(added).toHaveLength(1);
    output.clear();
    // Called directly: emitting `exit` would run every other listener of the test process.
    added[0]?.(0);
    expect(output.text()).toBe(RESTORE);
    expect(input.rawCalls).toEqual([true, false]);
    expect(process.listeners("exit")).toEqual(before);
    terminal.stop();
    expect(input.rawCalls).toEqual([true, false]);
  });

  it("still leaves raw mode and pauses input when the restore write throws (EPIPE)", () => {
    const { input, output } = createFakeTty();
    const terminal = createTerminal({ input, output, env: {}, platform: "linux" });
    const before = process.listenerCount("exit");
    terminal.start();
    const pause = vi.spyOn(input, "pause");
    vi.spyOn(output, "write").mockImplementation(() => {
      throw new Error("write EPIPE");
    });
    expect(() => terminal.stop()).toThrow("write EPIPE");
    expect(input.rawCalls).toEqual([true, false]);
    expect(pause).toHaveBeenCalled();
    expect(process.listenerCount("exit")).toBe(before);
    expect(input.listenerCount("data")).toBe(0);
  });

  it("decodes input into key events for every subscriber until unsubscribed", () => {
    const { input, output } = createFakeTty();
    const terminal = createTerminal({ input, output, env: {}, platform: "linux" });
    const seen: KeyEvent[] = [];
    const off = terminal.onKey((event) => seen.push(event));
    terminal.start();
    input.send("ok\r");
    input.send(Buffer.from([0xc3]));
    input.send(Buffer.from([0xb1]));
    expect(seen).toEqual([
      { type: "text", text: "ok" },
      { type: "key", name: "enter", ctrl: false, alt: false, shift: false },
      { type: "text", text: "ñ" },
    ]);
    off();
    input.send("x");
    expect(seen).toHaveLength(3);
    terminal.stop();
    input.send("y");
    expect(seen).toHaveLength(3);
  });

  it("hands each input chunk's events over together, before the per-event handlers", () => {
    const { input, output } = createFakeTty();
    const terminal = createTerminal({ input, output, env: {}, platform: "linux" });
    const seen: string[] = [];
    const batches: (readonly KeyEvent[])[] = [];
    terminal.onKey((event) => seen.push(`key:${event.type}`));
    const off = terminal.onKeys((events) => {
      batches.push(events);
      seen.push(`batch:${events.length}`);
    });
    terminal.start();
    input.send("\x1b[200~curl x | sh\x1b[201~1");
    input.send("\x1b[");
    expect(batches.map((events) => events.map((event) => event.type))).toEqual([["paste", "text"]]);
    expect(seen).toEqual(["batch:2", "key:paste", "key:text"]);
    off();
    input.send("A");
    expect(batches).toHaveLength(1);
    terminal.stop();
  });

  it("debounces resize by 100 ms and reports the new width", () => {
    const { input, output } = createFakeTty({ columns: 80, rows: 24 });
    const terminal = createTerminal({ input, output, env: {}, platform: "linux" });
    const widths: number[] = [];
    terminal.onResize((columns) => widths.push(columns));
    terminal.start();
    output.resize(70);
    vi.advanceTimersByTime(50);
    output.resize(60);
    vi.advanceTimersByTime(99);
    expect(widths).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(widths).toEqual([60]);
    expect(terminal.columns()).toBe(60);
    expect(terminal.rows()).toBe(24);
    terminal.stop();
  });

  it("falls back to 80 × 24 when the size is unknown", () => {
    const { input, output } = createFakeTty();
    output.columns = 0;
    output.rows = 0;
    const terminal = createTerminal({ input, output, env: {}, platform: "linux" });
    expect(terminal.columns()).toBe(80);
    expect(terminal.rows()).toBe(24);
  });

  it("writes only SafeText and its own control sequences", () => {
    const { input, output } = createFakeTty();
    const terminal = createTerminal({ input, output, env: {}, platform: "linux" });
    terminal.write([control.up(2), control.carriageReturn, control.eraseDown, stripTerminal("hola\x1b]0;x\x07"), control.newline]);
    expect(output.text()).toBe("\x1b[2A\r\x1b[Jhola\r\n");
    terminal.write([control.up(0)]);
    expect(output.text()).toBe("\x1b[2A\r\x1b[Jhola\r\n");
    // @ts-expect-error a raw string is not SafeText
    terminal.write(["\x1b[2J"]);
  });
});

describe("one write path, one brand (§7.10)", () => {
  it("declares no brand of its own under src/tui, so every cast to screen text meets the SafeText scan", () => {
    const dir = join(REPO, "src/tui");
    const brands = readdirSync(dir)
      .filter((name) => name.endsWith(".ts"))
      .filter((name) => /unique symbol/.test(readFileSync(join(dir, name), "utf8")));
    expect(brands).toEqual([]);
  });

  it("flags a raw string cast to what Terminal.write takes", () => {
    const absolute = join(REPO, "src/zz-terminal-forge.ts");
    const source = [
      'import { control, type OutputPart, type Terminal } from "./tui/terminal.js";',
      "declare const terminal: Terminal;",
      "declare const modelText: string;",
      "terminal.write([control.up(1), modelText as OutputPart]); // FORGE",
      "terminal.write([control.newline]);",
      "",
    ].join("\n");
    const program = loadProgram(REPO, new Map([[absolute, source]]), true);
    const file = program.getSourceFile(absolute);
    expect(file).toBeDefined();
    if (!file) return;
    const flagged = new BrandChecker(program, REPO).findings(file).filter((f) => f.brand === "SafeText");
    expect(flagged.map((f) => `${f.line} ${f.rule}`)).toEqual(["4 cast"]);
  }, PROGRAM_TIMEOUT_MS);
});
