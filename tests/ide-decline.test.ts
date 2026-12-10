/**
 * v0.4 audit a7#2 and a7#3: classic prompts inside the app (/setup, /ide) close with Esc and say so,
 * and answering "n" to /ide stops with one line instead of printing the manual setup and the local token.
 */
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as Term from "../src/lib/term.js";

const answers: boolean[] = [];
vi.mock("../src/lib/term.js", async (original) => {
  const real = await original<typeof Term>();
  return { ...real, isInteractive: () => true, confirm: vi.fn(async () => answers.shift() ?? false) };
});

const { ideCommand } = await import("../src/commands/ide.js");
const { insideApp, promptsInsideApp, wrapWords } = await import("../src/lib/term.js");
const { suspendCommand } = await import("../src/app/suspend.js");
const { getLang, setLang } = await import("../src/lib/lang.js");

let dir: string;
let saved: { readonly path: string | undefined; readonly home: string | undefined; readonly lang: ReturnType<typeof getLang> };
let printed: string[];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "freevibe-ide-decline-"));
  const bin = join(dir, "bin");
  await mkdir(bin);
  await writeFile(join(bin, "codium"), "#!/bin/sh\nexit 0\n");
  await chmod(join(bin, "codium"), 0o755);
  saved = { path: process.env.PATH, home: process.env.FREEVIBE_HOME, lang: getLang() };
  process.env.PATH = bin;
  process.env.FREEVIBE_HOME = join(dir, "home");
  printed = [];
  answers.length = 0;
  vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => { printed.push(String(chunk)); return true; });
});

afterEach(async () => {
  vi.restoreAllMocks();
  promptsInsideApp(false);
  setLang(saved.lang);
  if (saved.path === undefined) delete process.env.PATH; else process.env.PATH = saved.path;
  if (saved.home === undefined) delete process.env.FREEVIBE_HOME; else process.env.FREEVIBE_HOME = saved.home;
  await rm(dir, { recursive: true, force: true });
});

const text = (): string => printed.join("");

describe("/ide answered with n", () => {
  it.each([["en", "Not installed. Run freevibe ide again when you want it."], ["es", "No se ha instalado. Vuelve a ejecutar freevibe ide cuando quieras."]] as const)(
    "stops with one line and shows no manual setup or token (%s)", async (lang, line) => {
      setLang(lang);
      answers.push(false, false);
      expect(await ideCommand.run({ args: [], flags: { editor: "codium" } })).toBe(0);
      expect(text()).toContain(line);
      expect(text()).not.toContain("fv-local");
      expect(text()).not.toContain("127.0.0.1");
      expect(text()).not.toMatch(/OpenAI Compatible/u);
    });

  it("names /ide when it runs inside the app", async () => {
    setLang("en");
    answers.push(false, false);
    promptsInsideApp(true);
    await ideCommand.run({ args: [], flags: { editor: "codium" } });
    expect(text()).toContain("Run /ide again when you want it.");
  });

  it("shows the manual setup only when asked, wrapped between words", async () => {
    setLang("es");
    answers.push(false, true);
    Object.defineProperty(process.stdout, "columns", { value: 60, configurable: true });
    try {
      expect(await ideCommand.run({ args: [], flags: { editor: "codium" } })).toBe(0);
    } finally {
      Object.defineProperty(process.stdout, "columns", { value: undefined, configurable: true });
    }
    expect(text()).toContain("OpenAI Compatible");
    const rows = text().split("\n").filter((row) => !row.includes("http") && !row.includes(dir));
    // eslint-disable-next-line no-control-regex -- colours are stripped to measure the rows
    const wide = rows.map((row) => row.replace(/\u001b\[[0-9;]*m/gu, "")).filter((row) => row.length > 60);
    expect(wide).toEqual([]);
  });

  it("--print still prints the steps without asking", async () => {
    setLang("en");
    expect(await ideCommand.run({ args: [], flags: { editor: "codium", print: true } })).toBe(0);
    expect(text()).toContain("OpenAI Compatible");
  });
});

describe("wrapWords", () => {
  it("breaks between words and never inside one", () => {
    expect(wrapWords("uno dos tres cuatro", 8)).toEqual(["uno dos", "tres", "cuatro"]);
    expect(wrapWords("experimental", 5)).toEqual(["experimental"]);
    expect(wrapWords("a\nb c", 10)).toEqual(["a", "b c"]);
  });
});

describe("classic commands inside the app", () => {
  it("prompts are in app mode only while the command runs, and a cancel is reported", async () => {
    const seen: boolean[] = [];
    const commits: string[] = [];
    const screen = { suspend: async () => undefined, resume: () => undefined, commit: (lines: readonly string[]) => { commits.push(...lines); } };
    const cancelled = Object.assign(new Error("The operation was aborted"), { name: "AbortError" });
    const command = { name: "x", summary: { en: "x", es: "x" }, usage: "x", run: async () => { seen.push(insideApp()); throw cancelled; } };
    setLang("en");
    expect(await suspendCommand(screen as never, command, [])).toBe(130);
    expect(seen).toEqual([true]);
    expect(insideApp()).toBe(false);
    expect(commits.join("\n")).toContain("Cancelled");
  });
});
