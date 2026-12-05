import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EXTENSIONS_DIR_ENV, ideCommand, installArgs, USER_DATA_DIR_ENV } from "../src/commands/ide.js";
import { EDITORS, knownCliPaths, locateEditorCli, spawnPlanFor } from "../src/configure/ide/editors.js";
import { EXTENSIONS } from "../src/configure/ide/extensions.js";

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "freevibe-ide-"));
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

describe("extensions", () => {
  it("uses the marketplace ids checked against VS Marketplace and Open VSX", () => {
    expect(EXTENSIONS.kilo.id).toBe("kilocode.kilo-code");
    expect(EXTENSIONS.cline.id).toBe("saoudrizwan.claude-dev");
    expect(EXTENSIONS.continue.id).toBe("continue.continue");
    expect(EXTENSIONS.continue.maintained).toBe(false);
    expect(EXTENSIONS.kilo.maintained).toBe(true);
  });

  it("Kilo steps carry the base URL, token, model and limits", () => {
    const text = EXTENSIONS.kilo.steps({ baseUrl: "http://127.0.0.1:4142/v1", token: "fv-local-x", alias: "coder" }).map((step) => step.en).join("\n");
    for (const part of ["OpenAI Compatible", "http://127.0.0.1:4142/v1", "fv-local-x", "coder", "128000", "16384"]) expect(text).toContain(part);
  });
});

describe("install command", () => {
  it("adds the scratch folders only when the testing variables are set", () => {
    expect(installArgs("kilocode.kilo-code", {})).toEqual(["--install-extension", "kilocode.kilo-code"]);
    expect(installArgs("x.y", { [EXTENSIONS_DIR_ENV]: "/e", [USER_DATA_DIR_ENV]: "/d" })).toEqual(["--extensions-dir", "/e", "--user-data-dir", "/d", "--install-extension", "x.y"]);
  });

  it("knows where editors install their CLI on each OS", () => {
    const mac = knownCliPaths(EDITORS.code, { home: "/Users/u", env: {}, platform: "darwin" });
    expect(mac[0]).toBe("/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code");
    const win = knownCliPaths(EDITORS.codium, { home: "C:\\Users\\u", env: { LOCALAPPDATA: "C:\\Users\\u\\AppData\\Local" }, platform: "win32" });
    expect(win[0]).toBe("C:\\Users\\u\\AppData\\Local\\Programs\\VSCodium\\bin\\codium.cmd");
    expect(knownCliPaths(EDITORS.code, { home: "/home/u", env: {}, platform: "linux" })).toContain("/usr/bin/code");
  });

  it("finds an editor CLI on PATH without a shell", async () => {
    const bin = join(dir, "bin");
    await mkdir(bin);
    await writeFile(join(bin, "codium"), "#!/bin/sh\n");
    await chmod(join(bin, "codium"), 0o755);
    const ctx = { home: dir, env: { PATH: bin }, platform: process.platform };
    expect(await locateEditorCli(EDITORS.codium, ctx)).toBe(join(bin, "codium"));
    expect(await locateEditorCli(EDITORS.kiro, { ...ctx, platform: "linux" })).toBeUndefined();
  });

  it("runs POSIX CLIs directly and Windows .cmd shims through the editor's own Node", async () => {
    const posix = await spawnPlanFor("/usr/bin/code", EDITORS.code, ["--install-extension", "a.b"], { home: "/h", env: {}, platform: "linux" });
    expect(posix).toEqual({ command: "/usr/bin/code", args: ["--install-extension", "a.b"], env: {} });
    const missing = await spawnPlanFor("C:\\nowhere\\bin\\code.cmd", EDITORS.code, [], { home: "C:\\h", env: {}, platform: "win32" });
    expect(missing).toBeUndefined();
  });
});

describe("freevibe ide", () => {
  it("rejects unknown editors and extensions", async () => {
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const errors: string[] = [];
    vi.spyOn(process.stderr, "write").mockImplementation((chunk: string | Uint8Array) => {
      errors.push(String(chunk));
      return true;
    });
    expect(await ideCommand.run({ args: [], flags: { editor: "notepad" } })).toBe(2);
    expect(await ideCommand.run({ args: [], flags: { extension: "copilot" } })).toBe(2);
    expect(errors.join("")).toContain("kilo, cline, continue");
  });
});
