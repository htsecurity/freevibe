/**
 * Which repository layouts ownsGitRepository takes as the project's own (polish 2026-12-07, after recheck
 * C-R1-3's planted-state limit). An empty or invalid `.git` folder makes git climb to a parent repository
 * and write outside the project; a gitfile, `commondir`, a git location or config variable in the
 * environment, or a `.git/config` that moves the work tree or names a program sends git elsewhere or runs
 * code. Fail closed: only a real `.git` folder (lstat) with a valid HEAD file, objects/ and refs/ folders,
 * no `commondir` and a plain config counts; everything else does not.
 *
 * Full now asks for every git command (polish review F1-F3, 2026-12-07): even the project's own repository
 * runs programs from .git/config, nested repositories and .git/hooks. So every case below also checks that
 * acceptsFullGrammar asks for every git command, own repository or not.
 *
 * Every shape is planted inside a parent repository, so a real `git rev-parse --show-toplevel` shows where
 * git would really work (the differential check at the end).
 */
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { classifyCommand } from "../src/agent/permissions/classify.js";
import { acceptsFullGrammar } from "../src/agent/permissions/full-grammar.js";
import { ownsGitRepository } from "../src/agent/permissions/full-grammar-git.js";
import { diskGrammarProject } from "../src/agent/permissions/full-grammar-project.js";
import { PLAIN_GIT_CONFIG, writeGitRepository } from "./helpers/git-repository.js";

type Env = Readonly<Record<string, string | undefined>>;

const GIT_COMMANDS = [
  "git status", "git status --short", "git diff", "git diff --stat", "git log -p", "git log --oneline -5", "git show HEAD:src/a.ts",
  "git add -A", "git commit -m wip", "git ls-files", "git rev-parse --show-toplevel", "git branch -a",
];

const made: string[] = [];
const tempDir = (prefix: string): string => {
  // Native realpath: on Windows the plain one keeps 8.3 short names (RUNNER~1) that git never prints.
  const dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), prefix)));
  made.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

/** git with only PATH and a scratch HOME: no user or system config, no GIT_* variable of this shell. */
const scratchHome = tempDir("fv-git-home-");
const GIT_ENV = { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: scratchHome, GIT_CONFIG_NOSYSTEM: "1" };
const git = (cwd: string, args: readonly string[]): string => execFileSync("git", args, { cwd, env: GIT_ENV, encoding: "utf8" }).trim();
/** Where git works, as a native realpath: git for Windows prints `C:/Users/…` with forward slashes. */
const toplevel = (cwd: string): string => realpathSync.native(git(cwd, ["rev-parse", "--show-toplevel"]));

/** A parent repository holding the project folder `parent/project` (with src/a.ts), so a climb is visible. */
function nestedProject(): string {
  const parent = tempDir("fv-git-parent-");
  git(parent, ["init", "-q"]);
  const root = path.join(parent, "project");
  mkdirSync(path.join(root, "src"), { recursive: true });
  writeFileSync(path.join(root, "src", "a.ts"), "export {};\n");
  return root;
}

/** Whether the layout counts as the project's own repository (no longer lets git run unasked). */
const owns = (root: string, env: Env = {}, platform: NodeJS.Platform = "darwin"): boolean => ownsGitRepository(root, env, platform);
const asksAll = (root: string, env: Env = {}, platform: NodeJS.Platform = "darwin"): boolean =>
  GIT_COMMANDS.every((command) => !acceptsFullGrammar(command, diskGrammarProject(root, platform, env)));
const dotGit = (root: string, ...parts: string[]): string => path.join(root, ".git", ...parts);

describe("the project's own repository counts as its own, and git still asks in Full (polish F1-F3)", () => {
  it("a repository made by git init", () => {
    const root = nestedProject();
    git(root, ["init", "-q"]);
    expect(owns(root)).toBe(true);
    expect(asksAll(root)).toBe(true);
  });

  it("the hand-written layout of tests/helpers/git-repository.ts, which real git takes as the repository", () => {
    const root = nestedProject();
    writeGitRepository(root);
    expect(toplevel(root)).toBe(root);
    expect(owns(root)).toBe(true);
    expect(asksAll(root)).toBe(true);
  });

  it("a detached HEAD (a full object id)", () => {
    const root = nestedProject();
    writeGitRepository(root);
    writeFileSync(dotGit(root, "HEAD"), `${"a".repeat(40)}\n`);
    expect(owns(root)).toBe(true);
    expect(asksAll(root)).toBe(true);
  });
});

/** Shapes planted on a valid repository (or instead of it); each one alone must make every git command ask. */
const PLANTED: readonly (readonly [string, (root: string) => void])[] = [
  ["no .git at all (git climbs to the parent)", () => undefined],
  ["an empty .git folder (git climbs)", (root) => mkdirSync(dotGit(root))],
  ["a gitfile pointing elsewhere (worktree or submodule)", (root) => writeFileSync(path.join(root, ".git"), "gitdir: /elsewhere/.git/worktrees/x\n")],
  ["a .git link to a valid repository", (root) => {
    const other = tempDir("fv-git-other-");
    writeGitRepository(other);
    symlinkSync(path.join(other, ".git"), path.join(root, ".git"));
  }],
  ["HEAD missing", (root) => { writeGitRepository(root); rmSync(dotGit(root, "HEAD")); }],
  ["HEAD empty (git climbs)", (root) => { writeGitRepository(root); writeFileSync(dotGit(root, "HEAD"), ""); }],
  ["HEAD garbage (git climbs)", (root) => { writeGitRepository(root); writeFileSync(dotGit(root, "HEAD"), "garbage\n"); }],
  ["HEAD a ref outside refs/", (root) => { writeGitRepository(root); writeFileSync(dotGit(root, "HEAD"), "ref: heads/main\n"); }],
  ["HEAD a short object id", (root) => { writeGitRepository(root); writeFileSync(dotGit(root, "HEAD"), "abc123\n"); }],
  ["HEAD a folder", (root) => { writeGitRepository(root); rmSync(dotGit(root, "HEAD")); mkdirSync(dotGit(root, "HEAD")); }],
  ["HEAD a link", (root) => {
    writeGitRepository(root);
    writeFileSync(dotGit(root, "HEAD.real"), "ref: refs/heads/main\n");
    rmSync(dotGit(root, "HEAD"));
    symlinkSync(dotGit(root, "HEAD.real"), dotGit(root, "HEAD"));
  }],
  ["objects missing", (root) => { writeGitRepository(root); rmSync(dotGit(root, "objects"), { recursive: true }); }],
  ["objects a file", (root) => { writeGitRepository(root); rmSync(dotGit(root, "objects"), { recursive: true }); writeFileSync(dotGit(root, "objects"), ""); }],
  ["objects a link to a folder", (root) => {
    writeGitRepository(root);
    rmSync(dotGit(root, "objects"), { recursive: true });
    symlinkSync(tempDir("fv-git-objects-"), dotGit(root, "objects"));
  }],
  ["refs missing", (root) => { writeGitRepository(root); rmSync(dotGit(root, "refs"), { recursive: true }); }],
  ["refs a link to a folder", (root) => {
    writeGitRepository(root);
    rmSync(dotGit(root, "refs"), { recursive: true });
    symlinkSync(tempDir("fv-git-refs-"), dotGit(root, "refs"));
  }],
  ["a commondir file (git reads config, hooks and objects from there)", (root) => {
    writeGitRepository(root);
    const other = tempDir("fv-git-common-");
    git(other, ["init", "-q"]);
    writeFileSync(dotGit(root, "commondir"), `${path.join(other, ".git")}\n`);
  }],
  ["config missing", (root) => { writeGitRepository(root); rmSync(dotGit(root, "config")); }],
  ["config a folder", (root) => { writeGitRepository(root); rmSync(dotGit(root, "config")); mkdirSync(dotGit(root, "config")); }],
  ["config a link", (root) => {
    writeGitRepository(root);
    const other = tempDir("fv-git-config-");
    writeFileSync(path.join(other, "config"), PLAIN_GIT_CONFIG);
    rmSync(dotGit(root, "config"));
    symlinkSync(path.join(other, "config"), dotGit(root, "config"));
  }],
  ["config with a NUL byte", (root) => { writeGitRepository(root); writeFileSync(dotGit(root, "config"), `${PLAIN_GIT_CONFIG}\0`); }],
  ["config over 1 MB", (root) => { writeGitRepository(root); writeFileSync(dotGit(root, "config"), `${PLAIN_GIT_CONFIG}${"#".repeat(1024 * 1024)}\n`); }],
];

describe("planted shapes are not the project's own repository, and ask for every git command", () => {
  it.each(PLANTED)("%s", (_name, plant) => {
    const root = nestedProject();
    plant(root);
    expect(owns(root)).toBe(false);
    expect(asksAll(root)).toBe(true);
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("objects not searchable (git climbs)", () => {
    const root = nestedProject();
    writeGitRepository(root);
    chmodSync(dotGit(root, "objects"), 0o600);
    try {
      expect(owns(root)).toBe(false);
      expect(asksAll(root)).toBe(true);
    } finally {
      chmodSync(dotGit(root, "objects"), 0o700);
    }
  });
});

/** Config keys that move git's work tree or run a program, each set with real `git config --local`. */
const CONFIG_KEYS: readonly (readonly [string, string])[] = [
  ["core.worktree", "/elsewhere"], ["core.hooksPath", "/elsewhere/hooks"], ["core.fsmonitor", "./x"], ["core.sshCommand", "./x"],
  ["core.editor", "./x"], ["core.pager", "./x"], ["include.path", "/elsewhere/config"], ["includeIf.gitdir:/x/.path", "/elsewhere/config"],
  ["alias.st", "!./x"], ["filter.lfs.clean", "./x"], ["diff.bin.textconv", "./x"], ["credential.helper", "./x"], ["diff.external", "./x"], ["diff.bin.command", "./x"],
  ["gpg.program", "./x"], ["commit.gpgSign", "true"], ["core.askPass", "./x"], ["hook.lint.command", "./x"], ["extensions.worktreeConfig", "true"],
  ["sequence.editor", "./x"], ["pager.log", "./x"],
];

describe("a .git/config that moves git or names a program asks", () => {
  it.each(CONFIG_KEYS)("%s (written by git config --local)", (key, value) => {
    const root = nestedProject();
    git(root, ["init", "-q"]);
    git(root, ["config", "--local", key, value]);
    expect(owns(root)).toBe(false);
    expect(asksAll(root)).toBe(true);
  });

  /** Mutations of the spelling: git folds section and key names, and takes a key on the section's line. */
  const spellings = (section: string, key: string): readonly string[] => [
    `[${section}]\n\t${key} = ./x\n`, `[${section.toUpperCase()}]\n\t${key.toUpperCase()} = ./x\n`, `[${section}] ${key} = ./x\n`,
    `[${section}]\n${key}=./x\n`, `[${section}]\n\t${key[0]?.toUpperCase() ?? ""}${key.slice(1)} = ./x\n`, `[${section} "x"]\n\t${key} = ./x\n`,
  ];
  const SPELLED = [["core", "worktree"], ["core", "hooksPath"], ["core", "fsmonitor"], ["alias", "st"], ["include", "path"], ["credential", "helper"]] as const;

  it.each(SPELLED.flatMap(([section, key]) => spellings(section, key).map((text) => [text] as const)))("%j", (text) => {
    const root = nestedProject();
    writeGitRepository(root);
    writeFileSync(dotGit(root, "config"), `${PLAIN_GIT_CONFIG}${text}`);
    expect(owns(root)).toBe(false);
    expect(asksAll(root)).toBe(true);
  });

  it("a plain remote and branch section still count as the project's own, and git still asks", () => {
    const root = nestedProject();
    git(root, ["init", "-q"]);
    git(root, ["remote", "add", "origin", "https://example.com/acme/app.git"]);
    git(root, ["config", "--local", "branch.main.remote", "origin"]);
    git(root, ["config", "--local", "user.name", "Ana"]);
    expect(owns(root)).toBe(true);
    expect(asksAll(root)).toBe(true);
  });
});

/** Variables that move git's repository, index, objects or config, or the programs it runs. */
const ENV_NAMES = [
  "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_COMMON_DIR", "GIT_CEILING_DIRECTORIES", "GIT_CONFIG",
  "GIT_CONFIG_GLOBAL", "GIT_CONFIG_SYSTEM", "GIT_CONFIG_COUNT", "GIT_CONFIG_KEY_0", "GIT_CONFIG_VALUE_0", "GIT_CONFIG_PARAMETERS", "GIT_EXEC_PATH",
];

describe("a git location or config variable in the agent's environment asks", () => {
  const root = nestedProject();
  writeGitRepository(root);

  it("counts as the project's own with none of them, and git still asks", () => {
    const env = { PATH: "/usr/bin", HOME: "/home/ana", GIT_EDITOR: "true", GIT_PAGER: "cat" };
    expect(owns(root, env)).toBe(true);
    expect(asksAll(root, env)).toBe(true);
  });

  it.each(ENV_NAMES.flatMap((name) => [[name, "/elsewhere"], [name, ""]] as const))("%s=%j", (name, value) => {
    expect(owns(root, { [name]: value })).toBe(false);
    expect(asksAll(root, { [name]: value })).toBe(true);
  });

  it.each(ENV_NAMES)("%s in any case on Windows", (name) => {
    expect(owns(root, { [name.toLowerCase()]: "x" }, "win32")).toBe(false);
    expect(asksAll(root, { [name.toLowerCase()]: "x" }, "win32")).toBe(true);
  });

  it("an unset variable (undefined) does not count", () => {
    expect(owns(root, { GIT_DIR: undefined })).toBe(true);
    expect(asksAll(root, { GIT_DIR: undefined })).toBe(true);
  });
});

describe("the disk project reads freevibe's own environment (process.env) by default", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });
  const root = nestedProject();
  writeGitRepository(root);
  const fullGrammar = (): boolean | undefined => classifyCommand("git status", { shell: "bash", root, fullGrammar: true }).fullGrammar;

  it("owns the repository with no git variable and not with GIT_DIR set; git status asks in Full either way (polish F1-F3)", () => {
    for (const name of ENV_NAMES) vi.stubEnv(name, undefined);
    expect(diskGrammarProject(root, "darwin").ownsGitRepository()).toBe(true);
    expect(fullGrammar()).toBe(false);
    vi.stubEnv("GIT_DIR", "/elsewhere");
    expect(diskGrammarProject(root, "darwin").ownsGitRepository()).toBe(false);
    expect(fullGrammar()).toBe(false);
  });
});

describe("differential: wherever the check says the project owns its repository, git agrees", () => {
  const SHAPES: readonly (readonly [string, (root: string) => void])[] = [
    ["git init", (root) => git(root, ["init", "-q"])],
    ["hand-written", (root) => writeGitRepository(root)],
    ["hand-written, detached", (root) => { writeGitRepository(root); writeFileSync(dotGit(root, "HEAD"), `${"b".repeat(40)}\n`); }],
    ...PLANTED,
  ];

  it.each(SHAPES)("%s", (_name, plant) => {
    const root = nestedProject();
    plant(root);
    if (!owns(root)) return;
    expect(toplevel(root)).toBe(root);
    expect(readFileSync(dotGit(root, "HEAD"), "utf8")).toMatch(/^(?:ref: refs\/|[0-9a-f]{40})/u);
  });
});
