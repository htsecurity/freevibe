/**
 * FREEVIBE_HOME is a protected target of Full mode's closed grammar too (PENDIENTE 13:40, web S3 part 1):
 * the classifier's name rules cannot follow a project link with another name into the home, nor a
 * recursive read of a project that holds the home. So the grammar refuses any operand that names the home
 * (`.freevibe` or a moved home's name, as written or by realpath), and accepts nothing at all while the
 * home (as given or its realpath) is at or under the project's real root: a directory operand, `.` or a
 * tool's implicit working folder would reach its keys. Each row is checked against the grammar alone and
 * through the whole Full decision.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { classifyCommand } from "../src/agent/permissions/classify.js";
import { acceptsFullGrammar } from "../src/agent/permissions/full-grammar.js";
import { diskGrammarProject } from "../src/agent/permissions/full-grammar-project.js";
import { createGrantStore } from "../src/agent/permissions/grants.js";
import { commandDecision } from "../src/agent/permissions/policy.js";
import type { HostExecutor } from "../src/agent/sandbox/types.js";
import type { HostToolContext, Redactor } from "../src/agent/types.js";

const made: string[] = [];
const savedHome = process.env.FREEVIBE_HOME;
afterEach(() => {
  if (savedHome === undefined) delete process.env.FREEVIBE_HOME;
  else process.env.FREEVIBE_HOME = savedHome;
});
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), prefix)));
  made.push(dir);
  return dir;
}

function writeFiles(root: string, files: Readonly<Record<string, string>>): void {
  for (const [relative, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, relative)), { recursive: true });
    writeFileSync(path.join(root, relative), content);
  }
}

const passthrough: Redactor = { redact: (text) => text, redactCommandOutput: (text) => text, longestSecret: 0 };

function decideFull(root: string, command: string): string {
  const executor: HostExecutor = { kind: "host", root, shellLabel: "bash", run: () => Promise.reject(new Error("never runs")) };
  const context: HostToolContext = { root, signal: new AbortController().signal, mode: "full", outBudgetChars: 8_000, redactor: passthrough, executor };
  const classification = classifyCommand(command, { shell: "bash", root, fullGrammar: true });
  return commandDecision({ context, command, classification, grants: createGrantStore(), projectChanged: false }).kind;
}

/** A project with its own repository, a.txt and src/a.ts; the moved home `fvdata` sits inside it with a key file. */
function projectHoldingHome(): string {
  const root = tempDir("fv-home-in-");
  mkdirSync(path.join(root, ".git"));
  writeFiles(root, { "a.txt": "a\n", "src/a.ts": "export {};\n", "fvdata/config.json": "{\"secret\":\"FAKE\"}\n" });
  symlinkSync(path.join(root, "fvdata"), path.join(root, "alias"));
  process.env.FREEVIBE_HOME = path.join(root, "fvdata");
  return root;
}

describe("a moved FREEVIBE_HOME inside the project", () => {
  it.each([
    "cat fvdata/config.json", "cat alias/config.json", "cat FVDATA/config.json", "cp a.txt alias/config.json", "rm alias/config.json",
    "grep -r FAKE", "grep -r FAKE .", "rg FAKE", "find . -name config.json", "du -sh", "tree", "cat a.txt",
    "cd fvdata && cat config.json",
  ])("asks: %s", (command) => {
    const root = projectHoldingHome();
    expect(acceptsFullGrammar(command, diskGrammarProject(root, "darwin"))).toBe(false);
    expect(decideFull(root, command)).toBe("ask");
  });

  // `ls`, `ls .` and `ls -R` are on the auto-run list, which runs in every mode (names only, no contents).
  it.each(["ls", "ls .", "ls -R"])("the grammar refuses %s (the auto-run list still lists names)", (command) => {
    const root = projectHoldingHome();
    expect(acceptsFullGrammar(command, diskGrammarProject(root, "darwin"))).toBe(false);
  });
});

describe("a moved FREEVIBE_HOME outside the project", () => {
  function projectBesideHome(): { readonly root: string; readonly home: string } {
    const base = tempDir("fv-home-out-");
    const root = path.join(base, "proj");
    const home = path.join(base, "fvdata");
    mkdirSync(path.join(root, ".git"), { recursive: true });
    writeFiles(root, { "a.txt": "a\n", "src/a.ts": "export {};\n" });
    writeFiles(home, { "config.json": "{\"secret\":\"FAKE\"}\n" });
    symlinkSync(home, path.join(root, "alias"));
    mkdirSync(path.join(root, "box", "fvdata"), { recursive: true });
    writeFileSync(path.join(root, "box", "fvdata", "notes.txt"), "n\n");
    process.env.FREEVIBE_HOME = home;
    return { root, home };
  }

  it.each(["cat alias/config.json", "cp a.txt alias/config.json", "ls box/fvdata", "cat box/fvdata/notes.txt"])("asks: %s", (command) => {
    const { root } = projectBesideHome();
    expect(acceptsFullGrammar(command, diskGrammarProject(root, "darwin"))).toBe(false);
    expect(decideFull(root, command)).toBe("ask");
  });

  it.each(["cat a.txt", "ls", "grep -r x src", "cp a.txt b.txt"])("still runs: %s", (command) => {
    const { root } = projectBesideHome();
    expect(acceptsFullGrammar(command, diskGrammarProject(root, "darwin"))).toBe(true);
    expect(decideFull(root, command)).toBe("run");
  });
});

describe("the default home's name", () => {
  it.each(["ls .freevibe", "cat .freevibe/notes.txt", "cat .FreeVibe/notes.txt", "touch .freevibe/x"])("asks for a project folder named like it: %s", (command) => {
    delete process.env.FREEVIBE_HOME;
    const root = tempDir("fv-home-name-");
    mkdirSync(path.join(root, ".git"));
    writeFiles(root, { ".freevibe/notes.txt": "n\n" });
    expect(acceptsFullGrammar(command, diskGrammarProject(root, "darwin"))).toBe(false);
  });
});
