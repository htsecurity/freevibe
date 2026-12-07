/**
 * Full mode never runs git unasked (polish review F1–F3, 2026-12-07). Inside the project's own, valid
 * repository git still reads `.git/config` (a promisor remote's `uploadpack` runs on `git log -p`), walks
 * every gitlink folder (a nested repository's config and hooks) and runs `.git/hooks` on add and commit.
 * Telling those apart means emulating git, so Full fails closed: every git command asks, as in Default.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { acceptsFullGrammar } from "../src/agent/permissions/full-grammar.js";
import { diskGrammarProject } from "../src/agent/permissions/full-grammar-project.js";
import { writeGitRepository } from "./helpers/git-repository.js";

const GIT_COMMANDS = [
  "git status", "git status --short", "git diff", "git diff --stat", "git log -p", "git log --oneline -5", "git show HEAD:src/a.ts",
  "git add -A", "git commit -m wip", "git ls-files", "git rev-parse --show-toplevel", "git branch -a", "git blame src/a.ts",
  "ls && git status", "git diff | head -5",
];

const made: string[] = [];
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

function project(): string {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "fv-git-asks-")));
  made.push(root);
  mkdirSync(path.join(root, "src"), { recursive: true });
  writeFileSync(path.join(root, "src", "a.ts"), "export {};\n");
  return root;
}

describe("Full never runs git unasked", () => {
  it("asks for every git command in the project's own repository made by git init", () => {
    const root = project();
    execFileSync("git", ["init", "-q"], { cwd: root, env: { PATH: process.env.PATH ?? "/usr/bin:/bin", GIT_CONFIG_NOSYSTEM: "1", HOME: root } });
    const grammar = diskGrammarProject(root, "darwin", {});
    for (const command of GIT_COMMANDS) expect(acceptsFullGrammar(command, grammar), command).toBe(false);
  });

  it("asks for every git command in the hand-written plain repository layout", () => {
    const root = project();
    writeGitRepository(root);
    const grammar = diskGrammarProject(root, "darwin", {});
    for (const command of GIT_COMMANDS) expect(acceptsFullGrammar(command, grammar), command).toBe(false);
  });

  it("still runs the plain file tools in the same project", () => {
    const root = project();
    writeGitRepository(root);
    const grammar = diskGrammarProject(root, "darwin", {});
    expect(acceptsFullGrammar("cat src/a.ts", grammar)).toBe(true);
  });
});
