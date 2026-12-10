import type * as Terminal from "../src/lib/term.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const io = vi.hoisted(() => ({ out: [] as string[], err: [] as string[] }));
vi.mock("../src/lib/term.js", async (original) => {
  const real = await original<typeof Terminal>();
  const toOut = (text = ""): void => { io.out.push(String(text)); };
  const toErr = (text = ""): void => { io.err.push(String(text)); };
  return { ...real, isInteractive: () => false, out: { ...real.out, line: toOut, hint: toOut, ok: toOut, info: toOut, error: toErr } };
});

const { main } = await import("../src/cli.js");
const { runApp } = await import("../src/app/main.js");
const { updateResultText } = await import("../src/commands/update.js");
const { versionMismatchNote } = await import("../src/commands/gateway.js");
const { connectCommand } = await import("../src/commands/connect.js");
const { setLang } = await import("../src/lib/lang.js");
const { createTempProject } = await import("./helpers/temp-project.js");

const cleanup: Array<() => Promise<void>> = [];
beforeEach(async () => {
  io.out = [];
  io.err = [];
  const project = await createTempProject({ "package.json": "{}" });
  cleanup.push(project.cleanup);
  vi.spyOn(process, "cwd").mockReturnValue(project.root);
});
afterEach(async () => {
  vi.restoreAllMocks();
  for (const close of cleanup.splice(0).reverse()) await close();
  setLang("en");
});

describe("an unknown provider gets the list of providers", () => {
  for (const command of ["test", "models"] as const) {
    it(`freevibe ${command} nosuch (en and es)`, async () => {
      await expect(main([command, "nosuch", "--lang", "en"])).resolves.toBe(2);
      expect(io.err.join("\n")).toContain('unknown provider "nosuch".');
      expect(io.out.join("\n")).toMatch(/Providers: .*\bgroq\b/u);
      io.out = [];
      await expect(main([command, "nosuch", "--lang", "es"])).resolves.toBe(2);
      expect(io.out.join("\n")).toMatch(/Proveedores: .*\bgroq\b/u);
    });
  }
});

describe("freevibe update", () => {
  it("says the catalog is already up to date when the date did not change", () => {
    expect(updateResultText("2026-12-04", "2026-12-04")).toEqual({ en: "Catalog already up to date (2026-12-04).", es: "El catálogo ya está al día (2026-12-04)." });
  });

  it("says from which date to which when it changed, and 'none' on a first download", () => {
    expect(updateResultText("2026-12-01", "2026-12-04")).toEqual({ en: "Catalog updated: 2026-12-01 → 2026-12-04", es: "Catálogo actualizado: 2026-12-01 → 2026-12-04" });
    expect(updateResultText(undefined, "2026-12-04")).toEqual({ en: "Catalog updated: none → 2026-12-04", es: "Catálogo actualizado: ninguno → 2026-12-04" });
  });
});

describe("freevibe status with a gateway of another version", () => {
  it("says how to restart it, and says nothing when the versions match", () => {
    expect(versionMismatchNote("0.3.0", "0.3.4")).toEqual({
      en: "That gateway is another version than this freevibe (v0.3.4). Restart it with: freevibe stop, then freevibe start",
      es: "Ese gateway es de otra versión que este freevibe (v0.3.4). Reinícialo con: freevibe stop y después freevibe start",
    });
    expect(versionMismatchNote("0.3.4", "0.3.4")).toBeUndefined();
  });
});

describe("freevibe connect", () => {
  it("has the same summary in both languages", () => {
    expect(connectCommand.summary).toEqual({
      en: "Connect any AI API (Anthropic, OpenAI, Gemini, Groq, custom...)",
      es: "Conecta cualquier API de IA (Anthropic, OpenAI, Gemini, Groq, custom...)",
    });
  });
});

describe("freevibe -p in a folder that was never trusted", () => {
  it("says what to do in plain words (en and es), and still refuses with exit 2", async () => {
    setLang("en");
    await expect(runApp({ args: [], flags: { prompt: "hola" } })).resolves.toBe(2);
    expect(io.err.join("\n")).toBe('This folder is not trusted yet. Run "freevibe" here once and choose "Yes, trust this folder and start", or add --trust to this command to trust it now.');
    io.err = [];
    setLang("es");
    await expect(runApp({ args: [], flags: { prompt: "hola" } })).resolves.toBe(2);
    expect(io.err.join("\n")).toBe('Esta carpeta aún no es de confianza. Ejecuta "freevibe" aquí una vez y elige «Sí, confiar en esta carpeta y empezar», o añade --trust a este comando para confiar en ella ahora.');
  });

  it("says --detach and --until do not exist in this version instead of 'detached runner'", async () => {
    setLang("en");
    await expect(runApp({ args: [], flags: { prompt: "hola", detach: true } })).resolves.toBe(2);
    expect(io.err.join("\n")).toBe("--detach and --until are not available in this version.");
  });
});
