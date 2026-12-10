import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

/**
 * The `freevibe` command is bin/freevibe.cjs: it checks the Node.js version before it loads the app,
 * because the app (an ES module) cannot: Node 16 died on its imports with a stack trace.
 */

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const LAUNCHER = join(ROOT, "bin", "freevibe.cjs");
const INSTALL_LINE = "curl -fsSL https://raw.githubusercontent.com/htsecurity/freevibe/main/install.sh | sh";

const verdictSchema = z.object({ kind: z.enum(["stop", "warn", "ok"]), lines: z.array(z.string()) });
type Verdict = z.infer<typeof verdictSchema>;
const launcherSchema = z.object({ nodeGuard: z.custom<(version: string, env: Record<string, string | undefined>, platform: string) => unknown>((value) => typeof value === "function") });

const launcher = launcherSchema.parse(createRequire(import.meta.url)(LAUNCHER));
const guard = (version: string, env: Record<string, string | undefined> = {}, platform = "darwin"): Verdict => verdictSchema.parse(launcher.nodeGuard(version, env, platform));

describe("node guard: the verdict", () => {
  it.each(["22.0.0", "24.24.0", "25.8.2"])("Node %s runs without a word", (version) => {
    expect(guard(version)).toEqual({ kind: "ok", lines: [] });
  });

  it.each(["16.20.2", "18.20.8", "19.9.0", "8.17.0", "nonsense"])("Node %s stops with the installer line, in English and Spanish", (version) => {
    const verdict = guard(version, { LANG: "en_US.UTF-8" });
    expect(verdict.kind).toBe("stop");
    const text = verdict.lines.join("\n");
    expect(text).toContain(`freevibe needs Node.js 22 or newer. You have ${version}.`);
    expect(text).toContain(`freevibe necesita Node.js 22 o superior. Tienes la ${version}.`);
    expect(verdict.lines.filter((line) => line.trim() === INSTALL_LINE)).toHaveLength(2);
  });

  it("on Windows, where the installer does not run, it points at nodejs.org instead", () => {
    const text = guard("18.20.8", {}, "win32").lines.join("\n");
    expect(text).not.toContain("install.sh");
    expect(text).toContain("Download the LTS installer from https://nodejs.org");
    expect(text).toContain("Descarga el instalador LTS de https://nodejs.org");
  });

  it.each(["20.19.5", "21.7.3"])("Node %s runs with one line, in the user's language", (version) => {
    expect(guard(version, { LANG: "en_US.UTF-8" })).toEqual({ kind: "warn", lines: [`freevibe: it is tested on Node.js 22 or newer; you have ${version} and it may misbehave.`] });
    expect(guard(version, { LANG: "es_ES.UTF-8" })).toEqual({ kind: "warn", lines: [`freevibe: está probado con Node.js 22 o superior; tienes la ${version} y puede fallar.`] });
    expect(guard(version, { LANG: "es_ES.UTF-8", FREEVIBE_LANG: "en" }).lines[0]).toContain("it is tested on");
    expect(guard(version, { LANG: "en_US.UTF-8", LC_ALL: "es_MX.UTF-8" }).lines[0]).toContain("está probado");
  });
});

describe("node guard: the command", () => {
  let dir = "";
  /** Preloaded with --require: makes the launcher see another Node.js version. */
  const fakeNode = (version: string): string => {
    const file = join(dir, `node-${version}.cjs`);
    writeFileSync(file, `Object.defineProperty(process, "versions", { value: Object.assign({}, process.versions, { node: ${JSON.stringify(version)} }) });\n`);
    return file;
  };
  const run = (args: readonly string[], env: Record<string, string> = {}): { status: number | null; stdout: string; stderr: string } => {
    // The machine's own environment (Windows needs it to start node), minus what picks the language.
    const inherited = Object.fromEntries(Object.entries(process.env).filter(([name]) => !["FREEVIBE_LANG", "LC_ALL", "LC_MESSAGES"].includes(name)));
    const result = spawnSync(process.execPath, [...args], { encoding: "utf8", env: { ...inherited, HOME: dir, FREEVIBE_HOME: join(dir, "fv"), LANG: "en_US.UTF-8", ...env } });
    return { status: result.status, stdout: result.stdout, stderr: result.stderr };
  };
  const version = z.object({ version: z.string() }).parse(JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"))).version;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "freevibe-guard-"));
  });
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("package.json starts freevibe through the launcher and ships it", () => {
    const pkg = z.object({ bin: z.object({ freevibe: z.string() }), files: z.array(z.string()) }).parse(JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")));
    expect(pkg.bin.freevibe).toBe("bin/freevibe.cjs");
    expect(pkg.files).toContain("bin");
    expect(pkg.files).toContain("dist");
  });

  it("is plain ES5 CommonJS, so an old Node.js can read it and reach the message", () => {
    const source = readFileSync(LAUNCHER, "utf8");
    expect(source.startsWith("#!/usr/bin/env node\n")).toBe(true);
    const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    expect(code).not.toMatch(/=>|`|\b(const|let|class|async|await)\s/);
    // No import before the check: the only require() calls come after it, inside start().
    expect(source).not.toMatch(/^\s*import\s/m);
    expect(source.indexOf("require(\"path\")")).toBeGreaterThan(source.indexOf("verdict.kind === \"stop\""));
    // node --check parses it as a script.
    expect(() => execFileSync(process.execPath, ["--check", LAUNCHER])).not.toThrow();
  });

  it("on a supported Node.js it runs the app and says nothing extra (the entry-point check passes)", () => {
    const result = run([LAUNCHER, "--version"]);
    expect(result).toEqual({ status: 0, stdout: `${version}\n`, stderr: "" });
  });

  it("on Node 16 it exits 1 with the message and no stack trace, before the app loads", () => {
    const result = run(["--require", fakeNode("16.20.2"), LAUNCHER, "doctor"]);
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("freevibe needs Node.js 22 or newer. You have 16.20.2.");
    expect(result.stderr).toContain("freevibe necesita Node.js 22 o superior. Tienes la 16.20.2.");
    expect(result.stderr).not.toMatch(/\bat \S+ \(|ERR_/);
  });

  it("on Node 20 it runs, with one stderr line", () => {
    const result = run(["--require", fakeNode("20.19.5"), LAUNCHER, "--version"], { LANG: "es_ES.UTF-8" });
    expect(result.status).toBe(0);
    expect(result.stdout).toBe(`${version}\n`);
    expect(result.stderr).toBe("freevibe: está probado con Node.js 22 o superior; tienes la 20.19.5 y puede fallar.\n");
  });
});
