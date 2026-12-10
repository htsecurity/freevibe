import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it } from "vitest";
import { classifyInput, completeSlash } from "../src/app/slash.js";
import { setLang, type Lang } from "../src/lib/lang.js";
import { ui } from "../src/lib/safe-text.js";
import { createRichScreen } from "../src/tui/rich-screen.js";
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

const DOWN = "\x1b[B";
const ENTER = "\r";
const TAB = "\t";

/** Types each chunk into a real rich screen wired to the real slash completion; returns what Enter submits. */
async function submitted(lang: Lang, chunks: readonly string[]): Promise<{ text: string; output: string }> {
  setLang(lang);
  const input = new FakeInput();
  const output = new FakeOutput();
  const screen = createRichScreen(createTerminal({ input, output, env: {}, platform: process.platform }));
  screen.start();
  const result = screen.readInput({ placeholder: ui({ en: "Task", es: "Tarea" }), history: [], complete: completeSlash });
  for (const chunk of chunks) input.emit("data", chunk);
  const settled = await Promise.race([result, new Promise<"pending">((resolve) => setTimeout(() => resolve("pending"), 50))]);
  screen.stop();
  if (settled === "pending" || settled.kind !== "submit") throw new Error(`no submit: ${JSON.stringify(settled)}`);
  return { text: settled.text, output: output.text };
}

const typed = (text: string): string[] => [...text];

afterEach(() => setLang("en"));

describe("slash palette: Enter submits what was typed", () => {
  for (const lang of ["es", "en"] as const) {
    it(`${lang}: '/s' + Enter does not quit`, async () => {
      const { text } = await submitted(lang, [...typed("/s"), ENTER]);
      expect(text).toBe("/s");
      const parsed = classifyInput(text);
      expect(parsed).toMatchObject({ kind: "slash", known: false });
    });

    it(`${lang}: bare '/' + Enter neither wipes the session, opens a command nor starts a model turn`, async () => {
      const { text } = await submitted(lang, ["/", ENTER]);
      expect(text).toBe("/");
      expect(classifyInput(text)).toMatchObject({ kind: "slash", known: false });
    });

    it(`${lang}: a destructive single candidate is never auto-picked from a prefix`, async () => {
      const prefix = lang === "es" ? "/nuev" : "/qui";
      const { text } = await submitted(lang, [...typed(prefix), ENTER]);
      expect(text).toBe(prefix);
      expect(classifyInput(text)).toMatchObject({ known: false });
    });
  }

  it("'/modelos' + Enter submits /modelos, never /modelos-rol", async () => {
    const { text } = await submitted("es", [...typed("/modelos"), ENTER]);
    expect(text).toBe("/modelos");
    expect(classifyInput(text)).toMatchObject({ name: "/modelo", known: true });
  });

  it("'/models' + Enter in English opens the model picker", async () => {
    const { text } = await submitted("en", [...typed("/models"), ENTER]);
    expect(classifyInput(text)).toMatchObject({ name: "/modelo", known: true });
  });

  it("moving the highlight with an arrow key makes Enter run the highlighted row", async () => {
    setLang("es");
    const candidates = completeSlash("/s", 2)?.candidates ?? [];
    expect(candidates.length).toBeGreaterThan(1);
    // Nothing is highlighted until the first arrow press, which marks row 0; the next one moves down.
    expect((await submitted("es", [...typed("/s"), DOWN, ENTER])).text).toBe(candidates[0]?.insert);
    expect((await submitted("es", [...typed("/s"), DOWN, DOWN, ENTER])).text).toBe(candidates[1]?.insert);
  });

  it("typing after moving the highlight forgets it again", async () => {
    const { text } = await submitted("es", [...typed("/s"), DOWN, "a", ENTER]);
    expect(text).toBe("/sa");
  });

  it("exactly one non-destructive candidate is picked on Enter", async () => {
    const { text } = await submitted("es", [...typed("/estadi"), ENTER]);
    expect(text).toBe("/estadisticas");
  });

  it("Enter on an @file palette still completes the file instead of submitting", async () => {
    setLang("es");
    const input = new FakeInput();
    const output = new FakeOutput();
    const screen = createRichScreen(createTerminal({ input, output, env: {}, platform: process.platform }));
    screen.start();
    const complete = (text: string, cursor: number) => text.slice(0, cursor).endsWith("@s")
      ? { start: cursor - 2, end: cursor, candidates: [{ insert: "@src/", label: ui({ en: "src/", es: "src/" }) }, { insert: "@scripts/", label: ui({ en: "scripts/", es: "scripts/" }) }] }
      : undefined;
    const result = screen.readInput({ placeholder: ui({ en: "Task", es: "Tarea" }), history: [], complete });
    for (const chunk of [...typed("mira @s"), ENTER, ENTER]) input.emit("data", chunk);
    await expect(result).resolves.toEqual({ kind: "submit", text: "mira @src/" });
    screen.stop();
  });

  it("Tab still completes the highlighted row without submitting", async () => {
    const { text } = await submitted("es", [...typed("/estadi"), TAB, " ", ENTER]);
    expect(text).toBe("/estadisticas ");
  });
});

describe("slash palette ranking", () => {
  it("exact match first, then the curated list, then alphabetical", () => {
    setLang("es");
    const all = (completeSlash("/", 1)?.candidates ?? []).map((c) => c.insert);
    expect(all.slice(0, 7)).toEqual(["/modelo", "/plan-uso", "/objetivo", "/presupuesto", "/estadisticas", "/sandbox", "/ayuda"]);
    const rest = all.slice(7);
    expect(rest).toEqual([...rest].sort((a, b) => a.localeCompare(b)));
    expect(completeSlash("/estado", 7)?.candidates[0]?.insert).toBe("/estado");
  });

  it("English names come first in the English UI", () => {
    setLang("en");
    const all = (completeSlash("/", 1)?.candidates ?? []).map((c) => c.insert);
    expect(all.slice(0, 7)).toEqual(["/model", "/plan", "/goal", "/maxcost", "/stats", "/sandbox", "/help"]);
  });

  it("shows a faint '+N more' row when the list overflows", async () => {
    setLang("es");
    const total = completeSlash("/", 1)?.candidates.length ?? 0;
    expect(total).toBeGreaterThan(7);
    const input = new FakeInput();
    const output = new FakeOutput();
    const screen = createRichScreen(createTerminal({ input, output, env: {}, platform: process.platform }));
    screen.start();
    void screen.readInput({ placeholder: ui({ en: "Task", es: "Tarea" }), history: [], complete: completeSlash });
    input.emit("data", "/");
    await new Promise((resolve) => setTimeout(resolve, 80));
    screen.stop();
    expect(output.text).toContain("/modelo");
    expect(output.text).toContain(`+${total - 7} más · sigue escribiendo`);
  });
});
