import type * as Terminal from "../src/lib/term.js";
import { beforeEach, describe, expect, it, vi } from "vitest";

const deps = vi.hoisted(() => ({ tty: false, line: vi.fn(), home: vi.fn(async () => 0), app: vi.fn(async () => 0) }));
vi.mock("../src/lib/term.js", async (original) => ({
  ...await original<typeof Terminal>(),
  isInteractive: () => deps.tty,
  out: { line: deps.line, error: deps.line },
}));
vi.mock("../src/commands/home.js", () => ({ homeCommand: { run: deps.home } }));
vi.mock("../src/commands/app.js", () => ({ runAppCommand: deps.app }));

import { main, parseArgs } from "../src/cli.js";

beforeEach(() => {
  vi.clearAllMocks();
  deps.tty = false;
});

describe("terminal agent entry", () => {
  it("keeps the home summary for a non-interactive invocation", async () => {
    await expect(main(["--lang", "en"])).resolves.toBe(0);
    expect(deps.home).toHaveBeenCalledOnce();
    expect(deps.app).not.toHaveBeenCalled();
    expect(deps.line).toHaveBeenCalledWith(expect.stringContaining('freevibe -p "task"'));
  });

  it("starts the app for TTY and prompt flags", async () => {
    deps.tty = true;
    await expect(main([])).resolves.toBe(0);
    deps.tty = false;
    await expect(main(["-p", "task", "--allow-command", "git status", "--allow-command=git diff"])).resolves.toBe(0);
    expect(deps.app).toHaveBeenCalledTimes(2);
    expect(deps.app).toHaveBeenLastCalledWith({ args: [], flags: { prompt: "task", "allow-command": "git diff" }, allowCommands: ["git status", "git diff"] });
  });

  it("documents --allow-tests in app --help, in English and Spanish", async () => {
    await expect(main(["app", "--help", "--lang", "en"])).resolves.toBe(0);
    expect(deps.line).toHaveBeenCalledWith(expect.stringContaining("--allow-tests: let -p run the project's tests and builds on your computer; they run the code the AI just wrote, with your account"));
    await expect(main(["app", "--help", "--lang", "es"])).resolves.toBe(0);
    expect(deps.line).toHaveBeenCalledWith(expect.stringContaining("--allow-tests: deja que -p ejecute los tests y builds del proyecto en tu ordenador; ejecutan el código que la IA acaba de escribir, con tu cuenta"));
    expect(parseArgs(["-p", "hola", "--allow-tests"]).flags["allow-tests"]).toBe(true);
  });

  it("recognizes short aliases and refuses a missing prompt", async () => {
    expect(parseArgs(["-c", "--mode=plan"]).flags).toEqual({ continue: true, mode: "plan" });
    await expect(main(["-p"])).resolves.toBe(2);
    expect(deps.app).not.toHaveBeenCalled();
  });

  it("leaves --version on the fast path", async () => {
    deps.tty = true;
    await expect(main(["--version"])).resolves.toBe(0);
    expect(deps.app).not.toHaveBeenCalled();
    expect(deps.home).not.toHaveBeenCalled();
  });
});
