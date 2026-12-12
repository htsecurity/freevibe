import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it } from "vitest";
import { classifyInput, completeSlash, SLASH_ALIASES } from "../src/app/slash.js";
import { BASIC_COMMANDS } from "../src/app/views/help.js";
import { setLang, type Lang } from "../src/lib/lang.js";
import { ui } from "../src/lib/safe-text.js";
import { createRichScreen } from "../src/tui/rich-screen.js";
import type { Completion } from "../src/tui/screen.js";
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

/** The command ids a typed text's palette offers, in order. */
function paletteIds(text: string): string[] {
  return (completeSlash(text, text.length)?.candidates ?? []).map((candidate) => SLASH_ALIASES.get(candidate.insert) ?? candidate.insert);
}

/** What a real rich screen draws after `text` is typed into it (ANSI included). */
async function drawn(lang: Lang, text: string, complete: (text: string, cursor: number) => Completion | undefined = completeSlash): Promise<string> {
  setLang(lang);
  const input = new FakeInput();
  const output = new FakeOutput();
  const screen = createRichScreen(createTerminal({ input, output, env: {}, platform: process.platform }));
  screen.start();
  void screen.readInput({ placeholder: ui({ en: "Task", es: "Tarea" }), history: [], complete });
  input.emit("data", text);
  await new Promise((resolve) => setTimeout(resolve, 80));
  screen.stop();
  return output.text;
}

const paletteText = (text: string, lang: Lang = "es"): Promise<string> => drawn(lang, text);

describe("slash palette ranking", () => {
  it("a bare / shows the 12 basic commands and a line that says how to find the rest", async () => {
    setLang("es");
    expect(paletteIds("/")).toEqual(BASIC_COMMANDS);
    const text = await paletteText("/");
    expect(text).toMatch(/\/ayuda todo/u);
    expect(text).toContain("Escribe para buscar entre todos · /ayuda todo");
    expect(text).toContain("/salir");
    expect(text).not.toContain("sigue escribiendo");
    expect(await paletteText("/", "en")).toContain("Type to search every command · /help all");
  });

  it("a bare / offers the current language's first name of each basic command, in order", () => {
    setLang("es");
    expect((completeSlash("/", 1)?.candidates ?? []).map((c) => c.insert)).toEqual(["/modelo", "/conectar", "/modo", "/nuevo", "/reanudar", "/deshacer", "/ajustes", "/uso", "/privacidad", "/idioma", "/ayuda", "/salir"]);
    setLang("en");
    expect((completeSlash("/", 1)?.candidates ?? []).map((c) => c.insert)).toEqual(["/model", "/connect", "/mode", "/new", "/resume", "/undo", "/settings", "/usage", "/privacy", "/lang", "/help", "/exit"]);
  });

  it("a typed prefix: exact match first, then the basic commands, then alphabetical", () => {
    setLang("es");
    const all = (completeSlash("/p", 2)?.candidates ?? []).map((c) => c.insert);
    // /ajustes (as /preferencias) and /privacidad are basic commands, in BASIC_COMMANDS order.
    expect(all.slice(0, 2)).toEqual(["/preferencias", "/privacidad"]);
    const rest = all.slice(2);
    expect(rest).toEqual([...rest].sort((a, b) => a.localeCompare(b)));
    expect(rest).toContain("/plan-uso");
    expect(completeSlash("/estado", 7)?.candidates[0]?.insert).toBe("/estado");
  });

  it("the down arrow reaches the twelfth basic command", async () => {
    const { text } = await submitted("es", ["/", ...Array.from({ length: 12 }, () => DOWN), ENTER]);
    expect(text).toBe("/salir");
  });

  it("a typed prefix with more rows than fit still shows a faint '+N more' row", async () => {
    const many = (text: string, cursor: number): Completion | undefined => text.slice(0, cursor) === "/x"
      ? { start: 0, end: cursor, kind: "slash", candidates: Array.from({ length: 15 }, (_, index) => ({ insert: `/x${index}`, label: ui({ en: `/x${index}`, es: `/x${index}` }) })) }
      : undefined;
    const text = await drawn("es", "/x", many);
    expect(text).toContain("/x11");
    expect(text).not.toContain("/x12");
    expect(text).toContain("+3 más · sigue escribiendo");
    expect(text).not.toContain("/ayuda todo");
  });
});
