/**
 * Review round 3 of Full mode's closed grammar (2026-12-07): a flag written after an operand (R3-1:
 * BSD getopt stops at the first operand, so `cp -R pkgs box -r` copies into a folder named `-r`), cp
 * and mv of plain files only, in-place writers with file operands only, `@` and value pieces in task
 * words, pytest node ids and `file:line` filters (F2), the enumerated search flags (F3) and bun's
 * script shorthands (F4).
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { classifyCommand } from "../src/agent/permissions/classify.js";
import { acceptsFullGrammar, type GrammarProject } from "../src/agent/permissions/full-grammar.js";
import { diskGrammarProject } from "../src/agent/permissions/full-grammar-project.js";
import { createGrantStore } from "../src/agent/permissions/grants.js";
import { commandDecision } from "../src/agent/permissions/policy.js";
import type { HostExecutor } from "../src/agent/sandbox/types.js";
import type { HostToolContext, Redactor } from "../src/agent/types.js";
import { createFullModeProject } from "./helpers/full-mode-project.js";

const made: string[] = [];
const tempDir = (prefix: string): string => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), prefix)));
  made.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

const SCRIPTS = new Set(["test", "lint", "typecheck", "check", "format"]);

/**
 * A project on disk: a.txt, b.txt, data.txt, a.test.ts, test_app.py, src/a.ts, tests/test_app.py,
 * box/ (a folder), box2/a.txt linking to src/a.ts (inside), src/link.ts linking to src/a.ts, dirlink
 * linking to box, pkgs/ext linking out of the project (C-BYP-2's precondition), node_modules/x/index.js.
 */
function project3(platform: NodeJS.Platform = "darwin"): GrammarProject {
  const root = tempDir("fv-r3-");
  const outside = tempDir("fv-r3-out-");
  mkdirSync(path.join(outside, "dir"));
  writeFileSync(path.join(outside, "dir", "important.txt"), "keep\n");
  for (const folder of ["src", "tests", "box", "box2", "pkgs", "node_modules/x"]) mkdirSync(path.join(root, folder), { recursive: true });
  for (const file of ["a.txt", "b.txt", "data.txt", "a.test.ts", "test_app.py", "src/a.ts", "tests/test_app.py", "node_modules/x/index.js"]) {
    writeFileSync(path.join(root, file), "x\n");
  }
  symlinkSync(path.join(root, "src", "a.ts"), path.join(root, "box2", "a.txt"));
  symlinkSync("a.ts", path.join(root, "src", "link.ts"));
  symlinkSync("box", path.join(root, "dirlink"));
  symlinkSync(path.join(outside, "dir"), path.join(root, "pkgs", "ext"));
  const disk = diskGrammarProject(root, platform);
  return { ...disk, hasScript: (name) => SCRIPTS.has(name) };
}

const project = project3();
const accepts = (command: string): boolean => acceptsFullGrammar(command, project);

describe("R3-1: no flag after an operand for any writer or uniq (BSD getopt reads it as an operand)", () => {
  it.each([
    "cp -R pkgs box -r", "cp a.txt box -r", "cp a.txt c.txt -r", "mkdir box/x -p", "uniq src/a.ts -c", "uniq data.txt -d", "uniq data.txt -u",
    "mkdir ./-r && cp -R pkgs box -r && touch ./-r/pkgs/ext/pwn.sh",
    "mkdir ./-R && cp -r pkgs box -R && touch ./-R/pkgs/ext/pwn.sh",
    "mkdir ./-r && cp -R pkgs box -r && rm ./-r/pkgs/ext/important.txt",
    "mkdir ./-R && cp -R pkgs box -r && eslint --fix ./-R/pkgs/ext/x.js && touch ./-R/pkgs/ext/created.sh && mkdir ./-R/pkgs/ext/newdir",
    "eslint src/a.ts --fix", "eslint src/a.ts --quiet", "prettier src/a.ts --write", "prettier src/a.ts -w", "prettier src/a.ts --check",
    "rm a.txt -f", "touch a.txt -c", "mv a.txt c.txt -f",
  ])("asks: %s", (command) => {
    expect(accepts(command)).toBe(false);
  });

  it.each([
    "cp -t box a.txt", "cp -tbox a.txt", "cp -rt box src", "cp -Rt box src", "cp -tr box src", "cp -vt box a.txt", "cp --target-directory=box a.txt",
    "cp --target-directory box a.txt", "cp --target box a.txt", "cp --t=box a.txt", "cp -T a.txt c.txt", "cp a.txt c.txt -T",
    "cp --no-target-directory a.txt c.txt", "cp a.txt -t box", "cp a.txt box -t", "cp -- a.txt c.txt", "mv -t box a.txt", "mv a.txt -t box",
    "mv a.txt box -t", "mv --target-directory=box a.txt", "mv --target-directory box a.txt", "mv -T a.txt c.txt", "mv a.txt c.txt -T", "mv -vt box a.txt",
  ])("asks: a target-directory flag in any spelling or place: %s", (command) => {
    expect(accepts(command)).toBe(false);
  });

  it.each(["mkdir -p box/x", "uniq -c data.txt", "cat data.txt | uniq -c", "cp a.txt c.txt", "mv a.txt c.txt", "eslint --fix src/a.ts", "prettier --write src/a.ts"])(
    "runs with the flags first: %s",
    (command) => {
      expect(accepts(command)).toBe(true);
    },
  );
});

describe("cp and mv move plain files only (landing-tree links, C rebuild ~13:50)", () => {
  it.each([
    "cp -r src backup", "cp -R src backup", "cp -r a.txt c.txt", "cp -R a.txt c.txt", "cp -R pkgs box", "cp src backup", "mv src dst", "mv box dst",
    "mv pkgs x", "mv src/link.ts x", "cp src/link.ts x", "cp a.txt src/link.ts", "mv a.txt src/link.ts", "cp a.txt dirlink", "cp a.txt dirlink/",
    "cp a.txt box2", "mv a.txt box2", "cp nope.txt c.txt", "mv nope.txt c.txt", "mkdir x && mv x y", "touch x && mv x y",
    "cp a.txt node_modules/x/index.js", "cp node_modules/x/index.js c.txt", "mv node_modules/x/index.js c.txt",
  ])("asks: %s", (command) => {
    expect(accepts(command)).toBe(false);
  });

  it.each([
    "cp a.txt c.txt", "cp a.txt b.txt", "cp a.txt box", "cp a.txt box/", "cp a.txt b.txt box", "mv a.txt box", "mv a.txt c.txt",
    "mkdir -p build && cp a.txt build/", "cp src/a.ts src/b.ts", "mv src/a.ts src/c.ts",
  ])("runs: %s", (command) => {
    expect(accepts(command)).toBe(true);
  });
});

describe("the chain rule still folds a plain-file copy's destination (C-BYP-5 spelled without cp -R)", () => {
  it.each([
    "cp src/a.ts 'ſ' && cat s", "cp src/a.ts S && cat s", "cp src/a.ts 'ẞ' && cat ss", "cp src/a.ts 'ß' && cat ss", "cp src/a.ts 'ﬀ' && cat ff",
    "mv a.txt 'ſ' && touch s", "cp a.txt BOX/c.txt && cat box/c.txt",
  ])("asks on macOS and on a case-sensitive file system alike: %j", (command) => {
    expect(acceptsFullGrammar(command, project3("darwin"))).toBe(false);
    expect(acceptsFullGrammar(command, project3("linux"))).toBe(false);
  });

  it("runs when the later operand is another name", () => {
    expect(accepts("cp src/a.ts 'ſ' && cat src/a.ts")).toBe(true);
  });
});

describe("in-place writers take existing regular files only (hard links in a tree, C rebuild ~15:15)", () => {
  it.each([
    "eslint --fix .", "eslint --fix src", "eslint --fix", "eslint --fix src/a.ts src", "eslint --fix src/link.ts", "eslint --fix src/new.ts",
    "prettier --write .", "prettier --write src", "prettier -w src", "prettier --write", "prettier -w", "prettier --check --write src",
    "prettier --write src/a.ts box", "prettier --write node_modules/x/index.js", "eslint --fix node_modules/x/index.js",
  ])("asks: %s", (command) => {
    expect(accepts(command)).toBe(false);
  });

  it.each([
    "eslint --fix src/a.ts", "eslint --fix src/a.ts a.test.ts", "prettier --write src/a.ts", "prettier -w src/a.ts a.txt", "eslint .", "eslint src",
    "eslint --quiet src", "prettier --check .", "prettier -c src", "prettier -l .", "prettier --list-different src",
  ])("runs: %s", (command) => {
    expect(accepts(command)).toBe(true);
  });
});

describe("task words never hold `@` or a value piece outside the project", () => {
  it.each([
    "pytest -k @args.txt", "pytest -k a@b", "pytest -m @x", "pytest -k 'a @b'", "pytest -m 'x@y'", "pytest tests/a@b.py", "pytest -k 'a|b'",
    "pytest -k 'a;b'", "pytest -k 'a-b'", "pytest -k 'a/b'", "npm test -- src/a@x.ts", "pnpm test -- src/@x", "bun test src/a@x",
    "npm test -- src/a=/abs", "npm test -- src/a.ts:/etc/x", "npm test -- src/a,/abs", "pnpm test -- src/x=/tmp/y", "yarn test -- src/a.ts,/abs/b.ts",
    "bun test src/a=/abs", "pytest tests/a.py:/abs", "npm test -- src/a:/x",
  ])("asks: %s", (command) => {
    expect(accepts(command)).toBe(false);
  });

  it.each([
    "pytest -k test_a", "pytest -k 'a or b'", "pytest -k 'login and not slow'", "pytest -m slow", "pytest -k 'TestX and test_y'",
    "npm test -- src/a.ts", "npm test -- src/a.ts:12", "npm test -- src/a.ts src/b.ts", "bun test src",
  ])("runs: %s", (command) => {
    expect(accepts(command)).toBe(true);
  });
});

describe("F2: pytest node ids and a `file:line` filter", () => {
  it.each([
    "pytest test_app.py::test_a", "pytest tests/test_app.py::test_a", "pytest tests/test_app.py::TestX::test_y", "pytest -q test_app.py::test_a",
    "pytest 'tests/test_app.py::test_a[1]'", "pytest 'tests/test_app.py::test_a[x-1.5]'", "npm test -- a.test.ts:42", "pnpm test -- a.test.ts:7",
  ])("runs: %s", (command) => {
    expect(accepts(command)).toBe(true);
  });

  it.each([
    "pytest test_app.py::", "pytest test_app.py::test-a", "pytest 'test_app.py::test_a[1'", "pytest 'test_app.py::a b'", "pytest jsr:x::test_a",
    "pytest test_app.py::test_a::", "pytest 'tests/test_app.py::test_a[@x]'", "pytest 'tests/test_app.py::test_a[a/b]'", "pytest ::test_a",
    "pytest test_app.py:::test_a", "npm test -- jsr:42", "npm test -- localhost:3000", "npm test -- http:42", "npm test -- a.test.ts:",
    "npm test -- a.test.ts:4a", "npm test -- nope.test.ts:42", "npm test -- a.test.ts:42:1", "npm test -- node:fs", "npm test -- src:42",
    "bun test a.test.ts:42",
  ])("asks: %s", (command) => {
    expect(accepts(command)).toBe(false);
  });
});

describe("F3: the enumerated read-only search flags", () => {
  it.each([
    "grep -rnE 'a|b' src", "grep -rniw foo src", "grep -rE x src", "grep -nE x src/a.ts", "grep -iE x src", "grep -rniE x src", "grep -rnw x src",
    "grep -E x src", "grep -w x src", "rg -t ts foo", "rg -t py foo src", "find src -name '*.ts'", "find . -iname 'readme*'",
    "find src -path src/a.ts", "find src -name a.ts",
  ])("runs: %s", (command) => {
    expect(accepts(command)).toBe(true);
  });

  it.each([
    "grep -R foo src", "grep -rR foo src", "grep -f pats src", "grep -rn foo --include x src", "grep --exclude x foo src", "rg -t 'ts,js' foo",
    "rg -t t@s foo", "rg -t t1 foo", "rg -g x foo", "rg --glob x foo", "rg --type ts foo", "rg --pre cat foo", "rg -z foo", "rg --files-from x",
    "find src -name '[ab].ts'", "find src -name 'a?.ts'", "find src -iname '{a,b}.ts'", "find . -path './node_modules/*'", "find . -not -path x",
    "find src -delete", "find src -newer a.txt", "find src -fprint out", "find src -name 'a b.ts'", "find src -name 'a/b'", "find src -path 'src/*'",
  ])("asks: %s", (command) => {
    expect(accepts(command)).toBe(false);
  });
});

describe("F4: bun's script shorthands, by the same existing-script rule as pnpm", () => {
  it.each(["bun lint", "bun typecheck", "bun check", "bun format"])("runs when the script exists: %s", (command) => {
    expect(accepts(command)).toBe(true);
  });

  it.each(["bun lint --fix", "bun lint src", "bun dev", "bun build", "bun test:unit", "bun x", "bun lint -- src"])("asks: %s", (command) => {
    expect(accepts(command)).toBe(false);
  });

  it("asks when the script is missing", () => {
    const noScripts: GrammarProject = { ...project, hasScript: () => false };
    for (const command of ["bun lint", "bun typecheck", "bun check", "bun format"]) expect(acceptsFullGrammar(command, noScripts)).toBe(false);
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

  it.each([
    "bun lint", "grep -rnE 'a|b' src", "grep -rniw foo src", "uniq -c data.txt", "eslint --fix src/a.ts", "prettier --write src/a.ts",
    "pytest tests/x.py::test_a", "npm test -- a.test.ts:42", "rg -t ts foo",
  ])("runs: %s", (command) => {
    expect(decideFull(command)).toBe("run");
  });

  it.each(["cp -r src backup", "prettier --write .", "eslint --fix src", "uniq data.txt -c", "mkdir build -p", "cp -t src a.txt", "pytest -k @args.txt"])(
    "asks: %s",
    (command) => {
      expect(decideFull(command)).toBe("ask");
    },
  );
});
