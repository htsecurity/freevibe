import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyFile } from "../src/configure/apply.js";
import { configureCommand, parseAlias } from "../src/commands/configure.js";
import { TOKEN } from "./configure-helpers.js";

const isWindows = process.platform === "win32";
const ENV_KEYS = ["HOME", "USERPROFILE", "XDG_CONFIG_HOME", "FREEVIBE_HOME", "CI", "CODEX_HOME", "COPILOT_HOME", "COPILOT_PROVIDERS_CONFIG", "PI_CODING_AGENT_DIR", "FREEVIBE_LANG"] as const;

let dir: string;
let saved: Record<string, string | undefined>;
let output: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "freevibe-configure-"));
  saved = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
  for (const key of ENV_KEYS) Reflect.deleteProperty(process.env, key);
  process.env.HOME = join(dir, "home");
  process.env.USERPROFILE = join(dir, "home");
  process.env.XDG_CONFIG_HOME = join(dir, "home", ".config");
  process.env.FREEVIBE_HOME = join(dir, "fv");
  process.env.CI = "1";
  output = "";
  vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
    output += String(chunk);
    return true;
  });
  vi.spyOn(process.stderr, "write").mockImplementation((chunk: string | Uint8Array) => {
    output += String(chunk);
    return true;
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  for (const key of ENV_KEYS) {
    if (saved[key] === undefined) Reflect.deleteProperty(process.env, key);
    else process.env[key] = saved[key];
  }
  await rm(dir, { recursive: true, force: true });
});

const run = (args: string[], flags: Record<string, string | boolean> = {}): Promise<number> => configureCommand.run({ args, flags });
const opencodeFile = (): string => join(dir, "home", ".config", "opencode", "opencode.json");
const backups = async (folder: string): Promise<string[]> => (await readdir(folder)).filter((name) => name.includes(".freevibe-backup-"));

describe("freevibe configure <tool>", () => {
  it("writes a new token-bearing file with mode 0600 and the gateway's real port and token", async () => {
    await mkdir(join(dir, "fv"), { recursive: true });
    await writeFile(join(dir, "fv", "config.json"), JSON.stringify({ token: TOKEN, port: 4199 }));
    expect(await run(["opencode"], { yes: true })).toBe(0);
    const text = await readFile(opencodeFile(), "utf8");
    expect(text).toContain("http://127.0.0.1:4199/v1");
    expect(text).toContain(TOKEN);
    if (!isWindows) expect((await stat(opencodeFile())).mode & 0o777).toBe(0o600);
    expect(output).toContain("freevibe start");
  });

  it("is idempotent: a second run reports 'already configured' and makes no backup", async () => {
    expect(await run(["opencode"], { yes: true })).toBe(0);
    const first = await readFile(opencodeFile(), "utf8");
    output = "";
    expect(await run(["opencode"], { yes: true })).toBe(0);
    expect(await readFile(opencodeFile(), "utf8")).toBe(first);
    expect(await backups(join(dir, "home", ".config", "opencode"))).toEqual([]);
    expect(output).toContain("already configured");
  });

  it("backs up an existing file before changing it; the token file loses group and other access", async () => {
    const folder = join(dir, "home", ".config", "opencode");
    await mkdir(folder, { recursive: true });
    const original = JSON.stringify({ theme: "dark", model: "mine/x" });
    await writeFile(opencodeFile(), original);
    if (!isWindows) await chmod(opencodeFile(), 0o640);
    expect(await run(["opencode"], { yes: true })).toBe(0);
    const [backup] = await backups(folder);
    expect(backup).toBeDefined();
    expect(await readFile(join(folder, backup ?? ""), "utf8")).toBe(original);
    const after = JSON.parse(await readFile(opencodeFile(), "utf8")) as { theme: string; model: string };
    expect(after).toMatchObject({ theme: "dark", model: "mine/x" });
    if (!isWindows) {
      expect((await stat(opencodeFile())).mode & 0o777).toBe(0o600);
      expect(output).toContain("its permissions are now 600");
    }
  });

  it("--print writes nothing", async () => {
    expect(await run(["crush"], { print: true, yes: true })).toBe(0);
    await expect(stat(join(dir, "home", ".config", "crush", "crushrc"))).rejects.toThrow();
    expect(output).toContain("--print");
  });

  it("--print and a run without --yes shorten the token; print-only steps show it in full", async () => {
    await mkdir(join(dir, "fv"), { recursive: true });
    await writeFile(join(dir, "fv", "config.json"), JSON.stringify({ token: TOKEN, port: 4199 }));
    expect(await run(["opencode"], { print: true })).toBe(0);
    expect(output).toContain("token shortened");
    expect(output).toContain(TOKEN.slice(0, 12));
    expect(output).not.toContain(TOKEN);
    output = "";
    expect(await run(["opencode"])).toBe(0);
    expect(output).not.toContain(TOKEN);
    output = "";
    expect(await run(["cline"])).toBe(0);
    expect(output).toContain(`-k ${TOKEN}`);
  });

  it("without --yes in a non-interactive shell it only prints and says how to apply", async () => {
    expect(await run(["pi"])).toBe(0);
    await expect(stat(join(dir, "home", ".pi", "agent", "models.json"))).rejects.toThrow();
    expect(output).toContain("freevibe configure pi --yes");
  });

  it("rejects an unknown --model and an unknown tool", async () => {
    expect(await run(["opencode"], { model: "auto" })).toBe(2);
    expect(output).toContain("coder, fast, reasoning");
    expect(await run(["nope"])).toBe(2);
    expect(() => parseAlias({ model: true })).toThrow();
    expect(parseAlias({ model: "freevibe/fast" })).toBe("fast");
    expect(parseAlias({ model: "FREEVIBE/Reasoning" })).toBe("reasoning");
    expect(parseAlias({})).toBe("coder");
  });

  it("explains unsupported tools and prints steps for print-only ones", async () => {
    expect(await run(["claude-code"])).toBe(1);
    expect(output).toContain("Anthropic");
    output = "";
    expect(await run(["cline"])).toBe(0);
    expect(output).toContain("cline auth -p openai-compatible");
  });

  it("lists every target when no tool is given", async () => {
    expect(await run([])).toBe(0);
    for (const id of ["opencode", "codex", "vscode-copilot", "antigravity"]) expect(output).toContain(id);
  });

  it("configure env prints the exports for the chosen shell", async () => {
    expect(await run(["env"], { shell: "fish" })).toBe(0);
    expect(output).toMatch(/set -gx OPENAI_BASE_URL 'http:\/\/127\.0\.0\.1:\d+\/v1'/);
    expect(output).toContain("set -gx FREEVIBE_API_KEY 'fv-local-");
    expect(await run(["env"], { shell: "cmd" })).toBe(2);
  });
});

describe("applyFile", () => {
  it("creates plain files 0644 and leaves unchanged files alone", async () => {
    const path = join(dir, "a", "plain.json");
    expect(await applyFile({ path, before: undefined, after: "{}\n", sensitive: false })).toMatchObject({ result: "created", mode: 0o644 });
    if (!isWindows) expect((await stat(path)).mode & 0o777).toBe(0o644);
    expect(await applyFile({ path, before: "{}\n", after: "{}\n", sensitive: false })).toEqual({ path, result: "unchanged" });
    expect(await backups(join(dir, "a"))).toEqual([]);
  });
});
