import { afterAll, describe, expect, it } from "vitest";
import { getLang, setLang } from "../src/lib/lang.js";
import type { SessionSummary } from "../src/agent/session-store.js";
import { classifyInput } from "../src/app/slash.js";
import {
  EMPTY_HANDOFF,
  firstErrorLine,
  HANDOFF_MAX_FILES,
  handoffOf,
  noteCommand,
  noteFiles,
  noteObjective,
  previousSession,
  recentSession,
  seedHandoff,
} from "../src/app/handoff.js";
import { handoffLines, lastSessionLines } from "../src/app/views/handoff.js";
import { welcomeLines } from "../src/app/views/welcome.js";
import { MINUTE, NOW, overflowing, plain, viewContext } from "./app-views-fixtures.js";

/** Session continuity: the welcome's last-session line, /continuar and the turn-end handoff block. */

const original = getLang();
afterAll(() => setLang(original));

const summary = (id: string, updatedAt: number, firstPrompt = "Haz un video de 30 s con el logo"): SessionSummary =>
  ({ id, createdAt: updatedAt - MINUTE, updatedAt, firstPrompt, requests: 2 });

const WELCOME = { version: "0.1.0", folder: "~/p", git: true, mode: "ask" as const, model: "kilo/kilo-auto/free", ready: [{ name: "Kilo", keyless: true }], instructions: [] };

describe("welcome: last session line", () => {
  it("shows «Última sesión hace 55 min: «…» · /continuar» above the start hint (es)", () => {
    const ctx = viewContext(80, "es");
    const lines = plain(welcomeLines({ ...WELCOME, lastSession: { ageMs: 55 * MINUTE, firstPrompt: "Haz un video de 30 s con el logo" } }, ctx));
    const index = lines.findIndex((line) => line.includes("Última sesión"));
    expect(lines[index]).toBe(" Última sesión hace 55 min: «Haz un video de 30 s con el logo» · /continuar");
    expect(lines[index + 1]).toMatch(/^ Escribe lo que quieres/u);
  });

  it("speaks English and says hours past 60 minutes", () => {
    const ctx = viewContext(120, "en");
    expect(plain(lastSessionLines({ ageMs: 3 * 60 * MINUTE, firstPrompt: "Fix the login" }, ctx))).toEqual([" Last session 3 h ago: “Fix the login” · /continue"]);
  });

  it("cuts a long prompt so the line fits 80 columns and keeps /continuar visible", () => {
    for (const lang of ["es", "en"] as const) {
      const ctx = viewContext(80, lang);
      const lines = lastSessionLines({ ageMs: 5 * MINUTE, firstPrompt: "palabra ".repeat(40) }, ctx);
      expect(overflowing(lines, ctx.width)).toEqual([]);
      expect(plain(lines)[0]).toMatch(lang === "es" ? /…» · \/continuar$/u : /…” · \/continue$/u);
    }
  });

  it("is absent without a recent session", () => {
    const text = plain(welcomeLines(WELCOME, viewContext(80, "es"))).join("\n");
    expect(text).not.toContain("Última sesión");
  });

  it("offers only sessions updated less than 24 h ago", () => {
    expect(recentSession(summary("a", NOW - 55 * MINUTE), NOW)).toEqual({ ageMs: 55 * MINUTE, firstPrompt: "Haz un video de 30 s con el logo" });
    expect(recentSession(summary("a", NOW - 24 * 60 * MINUTE), NOW)).toBeUndefined();
    expect(recentSession(undefined, NOW)).toBeUndefined();
  });
});

describe("/continuar", () => {
  it("is a known command, with /continue as its alias", () => {
    expect(classifyInput("/continuar")).toEqual({ kind: "slash", name: "/continuar", arg: "", known: true });
    expect(classifyInput("/continue")).toEqual({ kind: "slash", name: "/continuar", arg: "", known: true });
    expect(classifyInput("/reanudar")).toMatchObject({ name: "/reanudar", known: true });
  });

  it("picks the newest session that is not the one being written", () => {
    const sessions = [summary("current", NOW), summary("older", NOW - MINUTE), summary("oldest", NOW - 2 * MINUTE)];
    expect(previousSession(sessions, "current")?.id).toBe("older");
    expect(previousSession(sessions, undefined)?.id).toBe("current");
    expect(previousSession([summary("current", NOW)], "current")).toBeUndefined();
  });
});

describe("handoff block (deterministic)", () => {
  it("keeps the first user message as the objective", () => {
    const state = noteObjective(noteObjective(EMPTY_HANDOFF, "  Haz un\nvideo  "), "y ahora otra cosa");
    expect(state.objective).toBe("Haz un video");
  });

  it("collects changed files once, most recent last, at most HANDOFF_MAX_FILES", () => {
    const state = noteFiles(noteFiles(EMPTY_HANDOFF, ["a.ts", "b.ts"]), ["a.ts"]);
    expect(state.files).toEqual(["b.ts", "a.ts"]);
    const many = noteFiles(EMPTY_HANDOFF, Array.from({ length: 20 }, (_, i) => `f${i}.ts`));
    expect(many.files).toHaveLength(HANDOFF_MAX_FILES);
    expect(many.files.at(-1)).toBe("f19.ts");
  });

  it("records the last failing command with its first error line; a clean rerun clears it", () => {
    const output = "> app@1 test\n> vitest run\n\nFAIL tests/a.test.ts\nError: expected 1 to be 2\n    at a.test.ts:3";
    const failed = noteCommand(EMPTY_HANDOFF, { text: "npm test", exitCode: 1 }, output);
    expect(failed.failing).toEqual({ command: "npm test", error: "Error: expected 1 to be 2" });
    expect(noteCommand(failed, { text: "ls", exitCode: 0 }, "").failing).toEqual(failed.failing);
    expect(noteCommand(failed, { text: "npm test", exitCode: 0 }, "ok").failing).toBeUndefined();
    expect(noteCommand(EMPTY_HANDOFF, { text: "sleep 999", exitCode: null }, "").failing).toEqual({ command: "sleep 999", error: "" });
  });

  it("falls back to the first non-empty line when nothing reads like an error", () => {
    expect(firstErrorLine("\n\n  exit status 2\nmore")).toBe("exit status 2");
  });

  it("stores how the turn ended (done when the loop gave no reason)", () => {
    const state = noteFiles(noteObjective(EMPTY_HANDOFF, "Haz un video"), ["src/app.ts"]);
    expect(handoffOf(state, undefined)).toEqual({ objective: "Haz un video", files: ["src/app.ts"], ended: "done" });
    expect(handoffOf(state, "step-cap").ended).toBe("step-cap");
  });

  it("a resume seeds the state from the stored block, else from the first prompt", () => {
    const stored = { objective: "Haz un video", files: ["a.ts"], failing: { command: "npm test", error: "boom" }, ended: "error" };
    expect(seedHandoff(stored, "otra cosa")).toEqual({ objective: "Haz un video", files: ["a.ts"], failing: { command: "npm test", error: "boom" } });
    expect(seedHandoff(undefined, "Arregla el login")).toEqual({ objective: "Arregla el login", files: [] });
    expect(seedHandoff(undefined, "")).toEqual(EMPTY_HANDOFF);
  });

  it("prints the block on resume: objective, files, last failure and how it ended (es, en, 80 cols)", () => {
    const handoff = { objective: "Haz un video de 30 s con el logo", files: ["src/app.ts", "src/video.ts"], failing: { command: "npm test", error: "Error: expected 1 to be 2" }, ended: "step-cap" };
    const es = viewContext(80, "es", false);
    const esLines = handoffLines(handoff, es);
    expect(overflowing(esLines, es.width)).toEqual([]);
    expect(plain(esLines)).toEqual([
      " ⎿ Retomas: «Haz un video de 30 s con el logo»",
      "   Archivos     src/video.ts, src/app.ts",
      "   Último fallo npm test → Error: expected 1 to be 2",
      "   Final        paró en el límite de pasos",
    ]);
    const en = viewContext(80, "en", false);
    expect(plain(handoffLines({ ...handoff, failing: undefined, files: [], ended: "done" }, en))).toEqual([
      " ⎿ Resuming: “Haz un video de 30 s con el logo”",
      "   Ended        finished",
    ]);
  });
});
