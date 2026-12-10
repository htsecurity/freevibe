/** The welcome says which rule files freevibe loaded (finding a3#8): loaded, cut, left out, or nothing to say. */
import { describe, expect, it } from "vitest";
import { instructionsHeader, type LoadedInstructions } from "../src/agent/instructions.js";
import { welcomeLines, type WelcomeModel } from "../src/app/views/welcome.js";
import { overflowing, plain, viewContext } from "./app-views-fixtures.js";

const model: WelcomeModel = { version: "0.4.0", folder: "~/app", git: false, mode: "ask", model: "kilo/x", ready: [], instructions: [], isolated: true };
const file = { rel: "AGENTS.md", text: "Use pnpm.\n" };
const own = { rel: "~/.freevibe/AGENTS.md", text: "Answer in Spanish.\n", scope: "user" as const };
const loaded = (status: LoadedInstructions["status"], files = [own, file]): LoadedInstructions => ({
  files, skipped: [], status, cap: 8192, totalChars: 29, included: status === "omitted" || status === "none" ? [] : files,
});
const welcome = (status: LoadedInstructions["status"], lang: "en" | "es"): string => {
  const ctx = viewContext(100, lang);
  return plain(welcomeLines({ ...model, instructionsLine: instructionsHeader(loaded(status, status === "none" ? [] : [own, file])) }, ctx)).join("\n").replace(/\s+/gu, " ");
};

describe("welcome: loaded instructions", () => {
  it("lists the loaded files, the user's own first", () => {
    expect(welcome("loaded", "en")).toMatch(/Instructions: ~\/\.freevibe\/AGENTS\.md, AGENTS\.md \(0 KB\)/u);
    expect(welcome("loaded", "es")).toMatch(/Instrucciones: ~\/\.freevibe\/AGENTS\.md, AGENTS\.md \(0 KB\)/u);
  });

  it("says when they were cut or did not fit a small model", () => {
    expect(welcome("cut", "en")).toContain("cut)");
    expect(welcome("cut", "es")).toContain("recortado)");
    expect(welcome("omitted", "en")).toContain("not loaded: it does not fit this model's small window");
    expect(welcome("omitted", "es")).toContain("no cargado: no cabe en la ventana pequeña de este modelo");
  });

  it("adds no line when there are no instructions, and never overflows", () => {
    expect(welcome("none", "en")).not.toContain("Instructions");
    expect(plain(welcomeLines(model, viewContext(100, "en"))).join("\n")).not.toContain("Instructions");
    const narrow = viewContext(40, "es");
    expect(overflowing(welcomeLines({ ...model, instructionsLine: instructionsHeader(loaded("omitted")) }, narrow), narrow.width)).toEqual([]);
  });
});
