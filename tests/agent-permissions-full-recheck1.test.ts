/**
 * Recheck round 1 of Full mode's closed grammar (2026-12-07): a flag written after an operand of a
 * reader (C-R1-1: macOS cut, head, tail, cat, wc, ls and du stop reading flags at the first operand,
 * so `cut -c 1 src/a.ts -d /abs` reads /abs), diff of two regular files only (C-R1-2: diff follows a
 * file link inside a compared folder), git only in a project that holds its own repository (C-R1-3:
 * `git show HEAD:path`, `git diff` and `git log -p` cover the whole repository), and bun's `check`
 * and `format` shorthands in the whole Full decision (C-R1-4). Full now asks for every git command
 * (polish review F1-F3, 2026-12-07): C-R1-3 checks which layouts ownsGitRepository takes as the
 * project's own, and that Full asks for git in every one of them.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { classifyCommand } from "../src/agent/permissions/classify.js";
import { acceptsFullGrammar, type GrammarProject } from "../src/agent/permissions/full-grammar.js";
import { ownsGitRepository } from "../src/agent/permissions/full-grammar-git.js";
import { diskGrammarProject } from "../src/agent/permissions/full-grammar-project.js";
import { createGrantStore } from "../src/agent/permissions/grants.js";
import { commandDecision } from "../src/agent/permissions/policy.js";
import type { HostExecutor } from "../src/agent/sandbox/types.js";
import type { HostToolContext, Redactor } from "../src/agent/types.js";
import { createFullModeProject } from "./helpers/full-mode-project.js";
import { writeGitRepository } from "./helpers/git-repository.js";

const made: string[] = [];
const tempDir = (prefix: string): string => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), prefix)));
  made.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

const writeFiles = (root: string, files: readonly string[]): void => {
  for (const file of files) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), "x\n");
  }
};

/**
 * A project with its own `.git` folder: a.txt, b.txt, data.txt, src/a.ts, src/b.ts; links `5` and
 * `-n` to a file outside (the reviewer's tier-2 fixture); d1/l linking to a folder outside, d1/x to a
 * file outside, and d2/l/hosts.yml, d2/x regular files (C-R1-2's fixture). Its `.git` is a valid repository layout.
 */
function project1(): GrammarProject {
  const root = tempDir("fv-rc1-");
  const outside = tempDir("fv-rc1-out-");
  mkdirSync(path.join(outside, "dir"));
  writeFileSync(path.join(outside, "dir", "hosts.yml"), "oauth_token: fake\n");
  writeFileSync(path.join(outside, "secret.txt"), "TOP_SECRET_OUTSIDE\n");
  writeGitRepository(root);
  writeFiles(root, ["a.txt", "b.txt", "data.txt", "src/a.ts", "src/b.ts", "d2/l/hosts.yml", "d2/x"]);
  symlinkSync(path.join(outside, "secret.txt"), path.join(root, "5"));
  symlinkSync(path.join(outside, "secret.txt"), path.join(root, "-n"));
  mkdirSync(path.join(root, "d1"));
  symlinkSync(path.join(outside, "dir"), path.join(root, "d1", "l"));
  symlinkSync(path.join(outside, "secret.txt"), path.join(root, "d1", "x"));
  return diskGrammarProject(root, "darwin");
}

const project = project1();
const accepts = (command: string): boolean => acceptsFullGrammar(command, project);

describe("C-R1-1: no flag after an operand for any file tool but find (getopt stops at the first operand)", () => {
  it.each([
    "cut -c 1-999 src/a.ts -d /etc/hosts", "cut -c 1-999 src/a.ts -f /etc/hosts", "cut -c 1 src/a.ts -d /Users/x/.config/gh/hosts.yml",
    "cat src/a.ts | cut -c 1 src/b.ts -d /etc/hosts", "cat x | cut -c 1 a.txt -f /abs", "head src/a.ts -n 5", "head a.txt -n 5",
    "tail a.txt -n 5", "tail a.txt -5", "cat src/a.ts -n", "wc a.txt -l", "ls src -la", "du src -sh", "file a.txt -b", "diff a.txt b.txt -u",
    "sort data.txt -k 1", "sort data.txt -t /etc/hosts", "grep foo src -n", "grep foo src -e /etc/hosts", "rg foo src -n", "tree src -L 2",
    "tree src -I x", "echo a -n", "cat data.txt | uniq -c data.txt -d",
  ])("asks: %s", (command) => {
    expect(accepts(command)).toBe(false);
  });

  it.each([
    "cut -c 1-999 src/a.ts", "cut -d , -f 1 data.txt", "head -n 5 a.txt", "tail -5 a.txt", "cat -n src/a.ts", "wc -l a.txt", "ls -la src",
    "du -sh src", "file -b a.txt", "sort -k 1 data.txt", "grep -n foo src", "rg -n foo src", "tree -L 2 src", "echo -n a",
    "find src -name '*.ts'", "find . -type f -maxdepth 2",
  ])("runs: flags first, or a tool that reads flags anywhere: %s", (command) => {
    expect(accepts(command)).toBe(true);
  });

  it.each(["git log --oneline -- src", "git diff src --stat"])("git asks in Full (polish F1-F3): %s", (command) => {
    expect(accepts(command)).toBe(false);
  });
});

describe("C-R1-2: diff compares two regular files only", () => {
  it.each([
    "diff -r d1 d2", "diff -ru d1 d2", "diff -ur d1 d2", "diff d1 d2", "diff -u d1 d2", "diff -q d1 d2", "diff d1 d2/x", "diff d2/x d1",
    "diff d1/x d2/x", "diff a.txt d2", "diff -u a.txt nope.txt", "diff -u 5 a.txt",
  ])("asks: %s", (command) => {
    expect(accepts(command)).toBe(false);
  });

  it.each(["diff -u a.txt b.txt", "diff a.txt b.txt", "diff -q a.txt b.txt", "diff -u d2/x a.txt"])("runs: %s", (command) => {
    expect(accepts(command)).toBe(true);
  });
});

const GIT_COMMANDS = [
  "git show HEAD:apps/other/config.yml", "git diff", "git log -p", "git status", "git add -A", "git commit -m wip", "git log --oneline -5",
  "git ls-files", "git rev-parse --show-toplevel",
];

describe("C-R1-3: only the project's own .git entry counts as its repository, and Full asks for git in every layout", () => {
  /** repo/.git, the project root repo/apps/web, and the sibling repo/apps/other/config.yml (the reviewer's monorepo). */
  function monorepo(): { readonly repo: string; readonly web: string } {
    const repo = tempDir("fv-rc1-mono-");
    writeGitRepository(repo);
    writeFiles(repo, ["apps/web/src/a.ts", "apps/other/config.yml"]);
    return { repo, web: path.join(repo, "apps", "web") };
  }

  it.each(GIT_COMMANDS)("asks in a subfolder of a repository: %s", (command) => {
    const { web } = monorepo();
    expect(ownsGitRepository(web, {}, "darwin")).toBe(false);
    expect(acceptsFullGrammar(command, diskGrammarProject(web, "darwin"))).toBe(false);
  });

  it.each(GIT_COMMANDS)("asks when .git is a link to another repository: %s", (command) => {
    const { repo } = monorepo();
    const root = tempDir("fv-rc1-gitlink-");
    symlinkSync(path.join(repo, ".git"), path.join(root, ".git"));
    expect(ownsGitRepository(root, {}, "darwin")).toBe(false);
    expect(acceptsFullGrammar(command, diskGrammarProject(root, "darwin"))).toBe(false);
  });

  it.each(GIT_COMMANDS)("the project's own .git folder is its repository, and git still asks in Full (polish F1-F3): %s", (command) => {
    const { repo } = monorepo();
    expect(ownsGitRepository(repo, {}, "darwin")).toBe(true);
    expect(acceptsFullGrammar(command, diskGrammarProject(repo, "darwin", {}))).toBe(false);
  });

  it.each(GIT_COMMANDS)("asks with a .git file (a worktree or submodule: gitdir may point anywhere; polish 2026-12-07): %s", (command) => {
    const root = tempDir("fv-rc1-worktree-");
    writeFileSync(path.join(root, ".git"), "gitdir: /elsewhere/.git/worktrees/x\n");
    expect(ownsGitRepository(root, {}, "darwin")).toBe(false);
    expect(acceptsFullGrammar(command, diskGrammarProject(root, "darwin", {}))).toBe(false);
  });

  it.each(GIT_COMMANDS)("asks with an empty .git folder (git climbs to the parent repository; polish 2026-12-07): %s", (command) => {
    const { repo } = monorepo();
    const web = path.join(repo, "apps", "web");
    mkdirSync(path.join(web, ".git"));
    expect(ownsGitRepository(web, {}, "darwin")).toBe(false);
    expect(acceptsFullGrammar(command, diskGrammarProject(web, "darwin", {}))).toBe(false);
  });

  it("asks for every git subcommand outside any repository", () => {
    const root = tempDir("fv-rc1-norepo-");
    expect(ownsGitRepository(root, {}, "darwin")).toBe(false);
    for (const command of GIT_COMMANDS) expect(acceptsFullGrammar(command, diskGrammarProject(root, "darwin"))).toBe(false);
  });
});

describe("the whole Full decision (grammar and classifier) for this round's rows", () => {
  const fixture = createFullModeProject();
  afterAll(() => fixture.cleanup());
  const passthrough: Redactor = { redact: (text) => text, redactCommandOutput: (text) => text, longestSecret: 0 };
  const executor: HostExecutor = { kind: "host", root: fixture.root, shellLabel: "bash", run: () => Promise.reject(new Error("never runs")) };
  const context: HostToolContext = { root: fixture.root, signal: new AbortController().signal, mode: "full", outBudgetChars: 8_000, redactor: passthrough, executor };
  const decideFull = (command: string): string => {
    const classification = classifyCommand(command, { shell: "bash", root: fixture.root, projectPackages: fixture.packages, fullGrammar: true });
    return commandDecision({ context, command, classification, grants: createGrantStore(), projectChanged: false }).kind;
  };

  it.each(["bun check", "bun format", "diff -u a.txt b.txt", "cut -c 1 src/a.ts"])("runs: %s", (command) => {
    expect(decideFull(command)).toBe("run");
  });

  it.each(["git status", "git show HEAD:src/a.ts"])("git asks in Full (polish F1-F3): %s", (command) => {
    expect(decideFull(command)).toBe("ask");
  });

  it.each([
    "bun check --x", "bun format src", "cut -c 1-999 src/a.ts -d /etc/hosts", "cat src/a.ts | cut -c 1 a.txt -f /abs", "head a.txt -n 5",
    "diff -r src tests", "diff -u a b",
  ])("asks: %s", (command) => {
    expect(decideFull(command)).toBe("ask");
  });
});
