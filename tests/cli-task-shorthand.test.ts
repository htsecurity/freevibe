/**
 * a1#3: `freevibe "task"` was rejected as an unknown command. A quoted task now starts on that task: in
 * a terminal the app opens and the task is its first input; without one it is the same as -p. Bare words
 * are never a task, however many (review sec-agent 2: `freevibe login openrouter <key>` was sent to a
 * model): they are still an unknown command, with the closest command and the quoting hint, in English
 * and Spanish.
 */
import type * as Terminal from "../src/lib/term.js";
import { beforeEach, describe, expect, it, vi } from "vitest";

const deps = vi.hoisted(() => ({ tty: false, line: vi.fn(), error: vi.fn(), app: vi.fn(async () => 0) }));
vi.mock("../src/lib/term.js", async (original) => ({
  ...await original<typeof Terminal>(),
  isInteractive: () => deps.tty,
  out: { line: deps.line, error: deps.error },
}));
vi.mock("../src/commands/app.js", () => ({ runAppCommand: deps.app }));

import { main } from "../src/cli.js";
import { taskFromWords } from "../src/cli-task.js";

beforeEach(() => {
  vi.clearAllMocks();
  deps.tty = false;
});

describe('freevibe "task"', () => {
  it("without a terminal runs the task like -p, keeping the other flags", async () => {
    await expect(main(["make me a simple webpage that says hello", "--allow-edits", "--lang", "en"])).resolves.toBe(0);
    expect(deps.app).toHaveBeenCalledExactlyOnceWith({ args: [], flags: { "allow-edits": true, lang: "en", prompt: "make me a simple webpage that says hello" } });
    expect(deps.error).not.toHaveBeenCalled();
  });

  it("in a terminal opens the app with the task as its first input", async () => {
    deps.tty = true;
    await expect(main(["añade un formulario de contacto", "--lang", "es"])).resolves.toBe(0);
    expect(deps.app).toHaveBeenCalledExactlyOnceWith({ args: [], flags: { lang: "es" }, firstPrompt: "añade un formulario de contacto" });
  });

  it("three or more bare words are an unknown command, never a task", async () => {
    await expect(main(["fix", "the", "build", "--lang", "en"])).resolves.toBe(2);
    expect(deps.app).not.toHaveBeenCalled();
    expect(deps.error).toHaveBeenCalledTimes(1);
    expect(deps.line).toHaveBeenCalledWith('To give freevibe a task, put it in quotes: freevibe "add a contact form"');
  });

  it("a guessed command that carries a key is refused, and the app never starts", async () => {
    await expect(main(["login", "openrouter", "sk-or-v1-abc", "--lang", "es"])).resolves.toBe(2);
    expect(deps.app).not.toHaveBeenCalled();
    expect(deps.error).toHaveBeenCalledTimes(1);
    expect(deps.line).toHaveBeenCalledWith('Para darle una tarea a freevibe, ponla entre comillas: freevibe "añade un formulario de contacto"');
  });

  it("never takes bare words as a task, whatever they are", () => {
    const bare: ReadonlyArray<readonly string[]> = [
      ["login", "openrouter", "sk-or-v1-abc"],
      ["add", "key", "sk-or-v1-abc"],
      ["set", "openrouter", "key", "sk-or-v1-abcdefabcdefabcdefabcdef"],
      ["config", "set", "token", "abc"],
      ["uninstall", "freevibe", "now"],
      ["gateway", "start", "now"],
      ["sessions", "delete", "all"],
      ["fix", "the", "build"],
      ["kyes", "add", "groq"],
      ["gateway", "start"],
      ["modls"],
    ];
    for (const words of bare) {
      expect(taskFromWords(words), words.join(" ")).toBeUndefined();
    }
  });

  it("only the quoted form is a task; a quoted slash line, shell line, flag or blank is refused", () => {
    expect(taskFromWords(["add a contact form"])).toBe("add a contact form");
    expect(taskFromWords(["  añade un formulario de contacto "])).toBe("añade un formulario de contacto");
    expect(taskFromWords(["fix the build", "now"])).toBe("fix the build now");
    expect(taskFromWords(["/undo everything now"])).toBeUndefined();
    expect(taskFromWords(["  /exit now"])).toBeUndefined();
    expect(taskFromWords(["!rm -rf build"])).toBeUndefined();
    expect(taskFromWords(["-p do something"])).toBeUndefined();
    expect(taskFromWords(["   "])).toBeUndefined();
    expect(taskFromWords([])).toBeUndefined();
  });

  it("a single unknown word is an error with the closest command and the quoting hint (en)", async () => {
    await expect(main(["modls", "--lang", "en"])).resolves.toBe(2);
    expect(deps.app).not.toHaveBeenCalled();
    expect(deps.error).toHaveBeenCalledExactlyOnceWith('unknown command "modls". Did you mean: freevibe models?');
    expect(deps.line).toHaveBeenCalledWith('To give freevibe a task, put it in quotes: freevibe "add a contact form"');
  });

  it("says it in Spanish, and without a suggestion when nothing is close", async () => {
    await expect(main(["xyzzy", "--lang", "es"])).resolves.toBe(2);
    expect(deps.error).toHaveBeenCalledExactlyOnceWith('comando desconocido "xyzzy".');
    expect(deps.line).toHaveBeenCalledWith('Para darle una tarea a freevibe, ponla entre comillas: freevibe "añade un formulario de contacto"');
  });

  it("strips terminal sequences from the echoed word", async () => {
    await expect(main(["bad\u001b[2Jword", "--lang", "en"])).resolves.toBe(2);
    expect(String(deps.error.mock.calls[0]?.[0])).not.toContain("\u001b");
  });

  it("lists the form in --help", async () => {
    await expect(main(["--help", "--lang", "en"])).resolves.toBe(0);
    expect(deps.line).toHaveBeenCalledWith(expect.stringContaining('freevibe "task"'));
  });
});
