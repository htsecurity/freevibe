/** app.json by hand: one bad value never shows a raw schema dump, and nothing unsafe is guessed. */
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AppStateFileError, readAppState, readAppStateReport, updateAppState } from "../src/app/app-state.js";
import { setLang } from "../src/lib/lang.js";

let home: string;
let file: string;
const saved = process.env.FREEVIBE_HOME;

beforeEach(() => {
  home = realpathSync(mkdtempSync(path.join(tmpdir(), "fv-appstate-")));
  file = path.join(home, "app.json");
  process.env.FREEVIBE_HOME = home;
});
afterEach(() => {
  setLang("en");
  if (saved === undefined) delete process.env.FREEVIBE_HOME;
  else process.env.FREEVIBE_HOME = saved;
});

describe("app.json with a value freevibe does not understand", () => {
  it("uses the default for a harmless setting and says which one, naming the file", async () => {
    writeFileSync(file, JSON.stringify({ effort: "ultra", thinking: true }));
    const report = await readAppStateReport();
    expect(report.state.effort).toBe("medium");
    expect(report.state.thinking).toBe(true);
    expect(report.notices).toEqual([{
      en: `${file} has a setting freevibe does not understand (effort: "ultra"). Using the default for now. Fix it with /settings.`,
      es: `${file} tiene un ajuste que freevibe no entiende (effort: "ultra"). Se usa el valor por defecto. Arréglalo con /ajustes.`,
    }]);
    expect((await readAppState()).effort).toBe("medium");
  });

  it("falls back to asking when the saved mode or trust is not understood", async () => {
    writeFileSync(file, JSON.stringify({ mode: "yolo", trustedFolders: ["/x"], privacyAck: "yes" }));
    const report = await readAppStateReport();
    expect(report.state.mode).toBe("ask");
    expect(report.state.trustedFolders).toEqual({});
    expect(report.state.privacyAck).toBe(false);
    expect(report.notices).toHaveLength(3);
  });

  it("stops, naming file, key and value, when guessing could spend money or open the sandbox", async () => {
    for (const [key, value] of [["budgetUsd", "5"], ["sandboxNetwork", "offlin"], ["webShell", "no"], ["maxStepUsd", 0]] as const) {
      writeFileSync(file, JSON.stringify({ [key]: value, effort: "ultra" }));
      const error = await readAppStateReport().catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(AppStateFileError);
      expect((error as Error).message).toBe(`${file} has a setting freevibe cannot use (${key}: ${JSON.stringify(value)}). Fix that line, or delete it to go back to the default.`);
    }
    setLang("es");
    await expect(readAppState()).rejects.toThrow(`${file} tiene un ajuste que freevibe no puede usar (maxStepUsd: 0). Corrige esa línea, o bórrala para volver al valor por defecto.`);
  });

  it("stops on broken JSON with a message that names the file, in both languages, and leaves the file alone", async () => {
    writeFileSync(file, '{ "effort": "high", }');
    await expect(readAppState()).rejects.toThrow(`${file} is not valid JSON. Fix it, or delete it to start with the default preferences.`);
    setLang("es");
    await expect(readAppState()).rejects.toThrow(`${file} no es JSON válido. Corrígelo, o bórralo para empezar con las preferencias por defecto.`);
    expect(readFileSync(file, "utf8")).toBe('{ "effort": "high", }');
  });

  it("reads a good or missing file with no notice, and a later save writes the default over the bad value", async () => {
    expect((await readAppStateReport()).notices).toEqual([]);
    writeFileSync(file, JSON.stringify({ effort: "ultra", budgetUsd: 3 }));
    const next = await updateAppState((state) => ({ ...state, thinking: true }));
    expect(next).toMatchObject({ effort: "medium", budgetUsd: 3, thinking: true });
    expect((await readAppStateReport()).notices).toEqual([]);
  });

  it("never prints control characters from a saved value", async () => {
    writeFileSync(file, JSON.stringify({ effort: "a\u001b[31mb".repeat(30) }));
    const [notice] = (await readAppStateReport()).notices;
    expect(notice?.en).not.toContain("\u001b");
    expect(notice?.en.length).toBeLessThan(file.length + 160);
  });
});
