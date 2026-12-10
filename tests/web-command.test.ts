/**
 * `freevibe web [folder] [--port N] [--code] [--no-open]` (web spec SC-1, §6.1): the folder is checked in
 * the CLI before anything starts, and the command is registered. The launch flow itself is covered by
 * web-launch.test.ts.
 */
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { COMMANDS } from "../src/cli.js";
import { resolveWebFolder, webCommand, webLaunchLang, webMode } from "../src/commands/web.js";
import { detectLangSource, setLang } from "../src/lib/lang.js";
import { launchCopy } from "../src/web/launch/copy.js";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "fv-web-cmd-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("freevibe web", () => {
  it("is a registered command", () => {
    expect(COMMANDS.map((command) => command.name)).toContain("web");
    expect(webCommand.usage).toContain("--code");
  });

  it("realpaths an existing folder", async () => {
    const result = await resolveWebFolder(join(dir, ".", ""));
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.folder.endsWith(basename(dir))).toBe(true);
  });

  it("refuses a missing folder and a file", async () => {
    expect((await resolveWebFolder(join(dir, "missing"))).ok).toBe(false);
    await writeFile(join(dir, "file.txt"), "x");
    expect((await resolveWebFolder(join(dir, "file.txt"))).ok).toBe(false);
  });

  it("refuses a missing folder before starting anything (exit 1)", async () => {
    expect(await webCommand.run({ args: [join(dir, "missing")], flags: {} })).toBe(1);
  });

  it("a folder with a bidi character is refused with the reason, spelled, never with the raw character (S5-R3-06)", async () => {
    const bidi = join(dir, "factura\u202Etxt.exe");
    await mkdir(bidi);
    setLang("es");
    const refused = await resolveWebFolder(bidi);
    expect(refused.ok).toBe(false);
    if (refused.ok) return;
    expect(refused.message).not.toMatch(/[\u202A-\u202E\u2066-\u2069]/u);
    expect(refused.message).toContain("factura⟨U+202E⟩txt.exe");
    expect(refused.message).toContain("caracteres invisibles");
    expect(refused.message).toContain("Explorar");
    expect(refused.message).not.toContain("No es una carpeta");
    setLang("en");
    const english = await resolveWebFolder(bidi);
    expect(english.ok ? "" : english.message).toContain("invisible");
    expect(english.ok ? "" : english.message).toContain("Browse");
  });

  it("a clean link to a bidi folder is refused the same way, naming the real folder (S5-R3-06)", async () => {
    const bidi = join(dir, "real\u2067name");
    await mkdir(bidi);
    await symlink(bidi, join(dir, "clean"));
    setLang("es");
    const refused = await resolveWebFolder(join(dir, "clean"));
    expect(refused.ok ? "" : refused.message).toContain("real⟨U+2067⟩name");
  });

  it("a missing folder's name is spelled too (S5-R3-06)", async () => {
    setLang("es");
    const refused = await resolveWebFolder(join(dir, "no\u202Eexiste"));
    expect(refused.ok ? "" : refused.message).toContain("No es una carpeta");
    expect(refused.ok ? "" : refused.message).toContain("no⟨U+202E⟩existe");
  });

  it("picks the mode from the flags: --code wins over --no-open", () => {
    expect(webMode({})).toBe("open");
    expect(webMode({ "no-open": true })).toBe("print");
    expect(webMode({ code: true, "no-open": true })).toBe("code");
  });
  it("--lang beats the language saved in config.json for the launch lines (a6#2)", () => {
    // cli.ts resolves flag > FREEVIBE_LANG > saved > system and calls setLang before a command runs.
    const detected = detectLangSource({ flag: "es", saved: "en", env: {} });
    setLang(detected.lang, detected.explicit);
    expect(launchCopy.opening(webLaunchLang(), "http://127.0.0.1:4324/")).toBe("Panel de freevibe: http://127.0.0.1:4324/");
    const back = detectLangSource({ flag: "en", saved: "es", env: {} });
    setLang(back.lang, back.explicit);
    expect(launchCopy.opening(webLaunchLang(), "http://127.0.0.1:4324/")).toBe("freevibe panel: http://127.0.0.1:4324/");
    const savedOnly = detectLangSource({ saved: "es", env: {} });
    setLang(savedOnly.lang, savedOnly.explicit);
    expect(webLaunchLang()).toBe("es");
    setLang("en");
  });

  it("the command never reads the language from the saved config on its own (a6#2)", async () => {
    const source = await readFile(join(import.meta.dirname, "..", "src", "commands", "web.ts"), "utf8");
    expect(source).not.toContain("config.lang");
  });
});
