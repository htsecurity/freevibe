import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ignoreBrokenPipe } from "../src/lib/term.js";

const errnoError = (code: string): NodeJS.ErrnoException => Object.assign(new Error(`write ${code}`), { code });

describe("ignoreBrokenPipe", () => {
  it("swallows EPIPE (the reader closed the pipe) without ending the process", () => {
    const stream = new EventEmitter();
    ignoreBrokenPipe(stream);
    expect(() => stream.emit("error", errnoError("EPIPE"))).not.toThrow();
    expect(() => stream.emit("error", errnoError("EPIPE"))).not.toThrow();
  });

  it("does not hide other write errors", () => {
    const stream = new EventEmitter();
    ignoreBrokenPipe(stream);
    expect(() => stream.emit("error", errnoError("ENOSPC"))).toThrow("write ENOSPC");
  });
});

const CLI = join(import.meta.dirname, "..", "dist", "cli.js");

/** Runs the built CLI with its stdout (or stderr) pipe closed by the reader before anything is written. */
function runWithClosedPipe(args: readonly string[], env: NodeJS.ProcessEnv, closed: "stdout" | "stderr"): Promise<number | null> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, ...args], { env, stdio: ["ignore", "pipe", "pipe"] });
    child.stdio[closed === "stdout" ? 1 : 2]?.destroy();
    child.stdio[closed === "stdout" ? 2 : 1]?.resume();
    child.once("error", reject);
    child.once("close", (code) => resolve(code));
  });
}

// The entry point is only wired in the compiled CLI (`pnpm build` / `pnpm run docs` refresh dist).
describe.skipIf(!existsSync(CLI) || process.platform === "win32")("the built CLI with a closed output pipe", () => {
  let dir: string;
  let env: NodeJS.ProcessEnv;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "freevibe-pipe-"));
    const home = join(dir, "home");
    env = {
      PATH: process.env.PATH,
      HOME: home,
      USERPROFILE: home,
      XDG_CONFIG_HOME: join(home, ".config"),
      FREEVIBE_HOME: join(dir, "fv"),
      CODEX_HOME: join(home, ".codex"),
      FREEVIBE_LANG: "en",
      NO_COLOR: "1",
    };
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("keeps the command's own exit code", async () => {
    expect(await runWithClosedPipe(["tools", "nope"], env, "stdout")).toBe(2);
    expect(await runWithClosedPipe(["tools", "nope"], env, "stderr")).toBe(2);
    expect(await runWithClosedPipe(["tools", "--json"], env, "stdout")).toBe(0);
  });

  it("still finishes the work: configure --yes writes the file", async () => {
    expect(await runWithClosedPipe(["configure", "codex", "--yes"], env, "stdout")).toBe(0);
    expect((await stat(join(dir, "home", ".codex", "freevibe.config.toml"))).isFile()).toBe(true);
  });
});
