import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PassThrough } from "node:stream";
import { c, confirmOrInterrupt, ignoreBrokenPipe, out } from "../src/lib/term.js";

describe("classic CLI accent", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("paints the brand purple (256-colour 135), the same accent as the rich interface", () => {
    vi.stubEnv("NO_COLOR", undefined);
    vi.stubEnv("FORCE_COLOR", "1");
    vi.stubEnv("FREEVIBE_THEME", undefined);
    vi.stubEnv("COLORFGBG", undefined);
    expect(c.accent("freevibe")).toBe("\u001b[38;5;135mfreevibe\u001b[39m");
    expect(c.lime).toBe(c.accent);
  });

  it("uses the light palette's accent when FREEVIBE_THEME or COLORFGBG says the background is light", () => {
    vi.stubEnv("NO_COLOR", undefined);
    vi.stubEnv("FORCE_COLOR", "1");
    vi.stubEnv("FREEVIBE_THEME", "light");
    expect(c.accent("freevibe")).toBe("\u001b[38;5;92mfreevibe\u001b[39m");
    vi.stubEnv("FREEVIBE_THEME", undefined);
    vi.stubEnv("COLORFGBG", "0;15");
    expect(c.accent("freevibe")).toBe("\u001b[38;5;92mfreevibe\u001b[39m");
    vi.stubEnv("FREEVIBE_THEME", "high-contrast");
    expect(c.accent("freevibe")).toBe("\u001b[1mfreevibe\u001b[22m");
    vi.stubEnv("FREEVIBE_THEME", "none");
    expect(c.accent("freevibe")).toBe("freevibe");
    expect(c.bold("freevibe")).toBe("freevibe");
  });

  it("prints plain text under NO_COLOR", () => {
    vi.stubEnv("NO_COLOR", "1");
    expect(c.accent("freevibe")).toBe("freevibe");
  });

  it("ignores an empty NO_COLOR, as the NO_COLOR convention says", () => {
    vi.stubEnv("NO_COLOR", "");
    vi.stubEnv("FORCE_COLOR", "1");
    expect(c.bold("freevibe")).toBe("\u001b[1mfreevibe\u001b[22m");
  });
});

describe("classic CLI glyphs", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  const printed = (run: () => void): string => {
    const chunks: string[] = [];
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => { chunks.push(String(chunk)); return true; });
    run();
    vi.restoreAllMocks();
    return chunks.join("");
  };

  it("prints ASCII marks when the locale is not UTF-8", () => {
    vi.stubEnv("NO_COLOR", "1");
    vi.stubEnv("LC_ALL", "C");
    const text = printed(() => { out.title("Status"); out.ok("ready"); out.fail("broken"); out.info("note"); });
    expect(text).toBe("\n| Status\n\n  + ready\n  x broken\n  > note\n");
    expect(text.replaceAll("\n", "")).toMatch(/^[\x20-\x7e]+$/);
  });

  it("keeps the Unicode marks on a UTF-8 locale", () => {
    vi.stubEnv("NO_COLOR", "1");
    vi.stubEnv("LC_ALL", "en_US.UTF-8");
    vi.stubEnv("TERM", "xterm-256color");
    vi.stubEnv("FREEVIBE_ASCII", undefined);
    expect(printed(() => { out.title("Status"); out.ok("ready"); })).toBe("\n▍ Status\n\n  ✓ ready\n");
  });
});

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

describe("confirmOrInterrupt: a yes/no question that tells Ctrl+C from the end of input", () => {
  /** Asks over a fake terminal and types `keys` once the question is shown. */
  async function answerWith(keys: string, defaultYes = false): Promise<{ readonly outcome: string; readonly shown: string }> {
    const input = new PassThrough();
    const output = new PassThrough();
    let shown = "";
    output.on("data", (chunk: Buffer) => { shown += chunk.toString(); });
    const asked = confirmOrInterrupt("Go?", defaultYes, { input, output, terminal: true });
    await new Promise((resolve) => setImmediate(resolve));
    input.write(keys);
    return { outcome: await asked, shown };
  }

  it("Ctrl+C is interrupted, Ctrl+D (end of input) is a no, and typed answers count as before", async () => {
    expect((await answerWith("\u0003")).outcome).toBe("interrupted");
    expect((await answerWith("\u0004")).outcome).toBe("no");
    expect((await answerWith("\u0004", true)).outcome).toBe("no");
    expect((await answerWith("y\r")).outcome).toBe("yes");
    expect((await answerWith("sí\r")).outcome).toBe("yes");
    expect((await answerWith("n\r", true)).outcome).toBe("no");
    expect((await answerWith("\r")).outcome).toBe("no");
    expect((await answerWith("\r", true)).outcome).toBe("yes");
  });

  it("ends the prompt's row after Ctrl+C or Ctrl+D so what prints next starts clean", async () => {
    expect((await answerWith("\u0003")).shown.endsWith("\n")).toBe(true);
    expect((await answerWith("\u0004")).shown.endsWith("\n")).toBe(true);
  });

  it("a closed input (a pipe that ends) is a no", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const asked = confirmOrInterrupt("Go?", true, { input, output, terminal: false });
    input.end();
    expect(await asked).toBe("no");
  });
});
