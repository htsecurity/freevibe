/** config.json by hand: errors in the user's language, a missing token repaired, unknown keys reported and kept. */
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ConfigFileError, configFileNotes, loadConfig, unknownConfigKeyNotes, unknownConfigKeys, updateConfig } from "../src/lib/config.js";
import { editDistance } from "../src/lib/edit-distance.js";
import { setLang } from "../src/lib/lang.js";

let home: string;
let file: string;
const saved = process.env.FREEVIBE_HOME;

beforeEach(() => {
  home = realpathSync(mkdtempSync(path.join(tmpdir(), "fv-config-")));
  file = path.join(home, "config.json");
  process.env.FREEVIBE_HOME = home;
});
afterEach(() => {
  setLang("en");
  if (saved === undefined) delete process.env.FREEVIBE_HOME;
  else process.env.FREEVIBE_HOME = saved;
});

const TOKEN = "fv-local-0123456789abcdefghij";
const readSaved = (): Record<string, unknown> => JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;

describe("config.json errors", () => {
  it("says broken JSON in English and in Spanish, naming the file", async () => {
    writeFileSync(file, '{ "port": 4312, }');
    await expect(loadConfig()).rejects.toThrow(`${file} is not valid JSON. Fix it or delete it to start over.`);
    setLang("es");
    await expect(loadConfig()).rejects.toThrow(`${file} no es JSON válido. Corrígelo o bórralo para empezar de cero.`);
    await expect(loadConfig()).rejects.toBeInstanceOf(ConfigFileError);
  });

  it("names the bad setting and what to do, in English", async () => {
    writeFileSync(file, JSON.stringify({ token: TOKEN, maxAttempts: 99 }));
    await expect(loadConfig()).rejects.toThrow(/config\.json has a setting freevibe cannot use \(maxAttempts: .*10.*\)\. Fix that line, or delete the file and freevibe will create a new one\./u);
  });

  it("names the bad setting and what to do, in Spanish, with no English left", async () => {
    setLang("es");
    writeFileSync(file, JSON.stringify({ token: TOKEN, maxAttempts: 99 }));
    const error = await loadConfig().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ConfigFileError);
    const message = (error as Error).message;
    expect(message).toContain("tiene un ajuste que freevibe no puede usar (maxAttempts: ");
    expect(message).toContain("Corrige esa línea, o borra el archivo y freevibe creará uno nuevo.");
    expect(message).not.toMatch(/Too big|expected|invalid settings/u);
  });
});

describe("config.json without a token", () => {
  it("gets a new token and keeps the hand-written port", async () => {
    writeFileSync(file, '{"port":4312}');
    const config = await loadConfig();
    expect(config.port).toBe(4312);
    expect(config.token).toMatch(/^fv-local-.{20,}$/u);
    expect(readSaved()).toMatchObject({ port: 4312, token: config.token });
    expect((await loadConfig()).token).toBe(config.token);
  });

  it("still refuses a token that is present but too short", async () => {
    writeFileSync(file, '{"port":4312,"token":"short"}');
    await expect(loadConfig()).rejects.toBeInstanceOf(ConfigFileError);
    expect(readSaved()).toEqual({ port: 4312, token: "short" });
  });

  it("still refuses another bad value next to the missing token, without rewriting the file", async () => {
    writeFileSync(file, '{"port":80}');
    await expect(loadConfig()).rejects.toThrow(/port/u);
    expect(readFileSync(file, "utf8")).toBe('{"port":80}');
  });
});

describe("unknown keys in config.json", () => {
  const text = JSON.stringify({ token: TOKEN, lang: "es", maxAtempts: 3, theme: "dark" });

  it("lists them, with a suggestion when a real key is close", () => {
    expect(unknownConfigKeys(text)).toEqual(["maxAtempts", "theme"]);
    expect(unknownConfigKeyNotes(text)).toEqual([
      "Unknown setting «maxAtempts» in config.json. Did you mean «maxAttempts»?",
      "Unknown setting «theme» in config.json.",
    ]);
    setLang("es");
    expect(unknownConfigKeyNotes(text)).toEqual([
      "Ajuste desconocido «maxAtempts» en config.json. ¿Quisiste decir «maxAttempts»?",
      "Ajuste desconocido «theme» en config.json.",
    ]);
  });

  it("reports them for the saved file and nothing for a clean or missing one", async () => {
    expect(await configFileNotes()).toEqual([]);
    writeFileSync(file, text);
    expect(await configFileNotes()).toHaveLength(2);
    expect(unknownConfigKeys("{ broken")).toEqual([]);
  });

  it("keeps them when freevibe saves the file", async () => {
    writeFileSync(file, text);
    await updateConfig({ port: 4313 });
    expect(readSaved()).toMatchObject({ port: 4313, maxAtempts: 3, theme: "dark", lang: "es", token: TOKEN });
  });

  it("strips odd characters from a key name it prints", () => {
    expect(unknownConfigKeyNotes(JSON.stringify({ "a\u001b[31mb": 1 }))[0]).not.toContain("\u001b");
  });
});

describe("editDistance", () => {
  it("counts a swap of two neighbours as one edit", () => {
    expect(editDistance("modle", "model")).toBe(1);
    expect(editDistance("modle", "mode")).toBe(1);
    expect(editDistance("abc", "abc")).toBe(0);
    expect(editDistance("", "abc")).toBe(3);
    expect(editDistance("kitten", "sitting")).toBe(3);
  });
});

describe("doctor and config.json", () => {
  it("explains a bad config.json in both languages and does not suggest `freevibe update`", async () => {
    const { doctorSections } = await import("../src/commands/doctor.js");
    writeFileSync(file, JSON.stringify({ token: TOKEN, maxAttempts: 99, maxAtempts: 3 }));
    const sections = await doctorSections({ commandCheck: false });
    const checks = sections.flatMap((section) => section.checks);
    const failed = checks.find((check) => check.status === "fail" && check.label.includes("config.json"));
    expect(failed?.label).toContain("has a setting freevibe cannot use (maxAttempts: ");
    expect(failed?.labelText?.es).toContain("tiene un ajuste que freevibe no puede usar (maxAttempts: ");
    expect(failed?.fix).toBeUndefined();
    expect(checks.some((check) => check.fix === "freevibe update" && check.label.includes("config.json"))).toBe(false);
    const warned = checks.find((check) => check.status === "warn" && check.label.includes("maxAtempts"));
    expect(warned?.label).toBe("Unknown setting «maxAtempts» in config.json. Did you mean «maxAttempts»?");
    expect(warned?.labelText?.es).toBe("Ajuste desconocido «maxAtempts» en config.json. ¿Quisiste decir «maxAttempts»?");
  }, 30_000);
});
