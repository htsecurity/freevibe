/**
 * Review round 2 of Full mode's closed grammar (2026-12-07): Unicode spellings of a copy destination
 * (C-BYP-5), writes through a hard link or into node_modules (C-BYP-6), URL-shaped task arguments
 * (C-BYP-8), the task shapes Auto already runs (R2-3) and Spanish punctuation inside quotes (R2-4).
 * Full now asks for every git command (polish review F1-F3, 2026-12-07): R2-4's commit messages ask,
 * and the same quoted text still runs through echo.
 */
import { linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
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

/** pkgs/ext links out of the project (review C-BYP-2's precondition); src/a.ts exists; `.git` is the project's own (recheck C-R1-3). */
function linkedProject(platform: NodeJS.Platform): { readonly root: string; readonly outside: string; readonly project: GrammarProject } {
  const root = tempDir("fv-r2-");
  const outside = tempDir("fv-r2-out-");
  mkdirSync(path.join(outside, "dir"));
  writeGitRepository(root);
  mkdirSync(path.join(root, "src"));
  writeFileSync(path.join(root, "src", "a.ts"), "export {};\n");
  mkdirSync(path.join(root, "pkgs"));
  symlinkSync(path.join(outside, "dir"), path.join(root, "pkgs", "ext"));
  return { root, outside, project: diskGrammarProject(root, platform) };
}

const NFC_CAFE = "café";
const NFD_CAFE = "café";

describe("C-BYP-5: a copy destination spelled the way macOS treats as the same name", () => {
  const bypasses = [
    "cp -R pkgs 'ſ' && cp src/a.ts s/ext/pwn1.sh",
    `cp -R pkgs '${NFC_CAFE}' && cp src/a.ts '${NFD_CAFE}/ext/pwn2.sh'`,
    `cp -R pkgs '${NFD_CAFE}' && cp src/a.ts '${NFC_CAFE}/ext/pwn2.sh'`,
    "mv pkgs 'ﬀ' && touch ff/ext/pwn3.sh",
    "cp -R pkgs 'ẞ' && cp src/a.ts ss/ext/pwn4.sh",
    "cp -R pkgs 'ß' && cp src/a.ts ss/ext/pwn5.sh",
    "cp -R pkgs S && cp src/a.ts s/ext/pwn6.sh",
  ];

  it.each(bypasses)("asks on macOS and on a case-sensitive file system alike: %j", (command) => {
    expect(acceptsFullGrammar(command, linkedProject("darwin").project)).toBe(false);
    expect(acceptsFullGrammar(command, linkedProject("linux").project)).toBe(false);
  });

  it("still runs a chain whose later operand is a different name", () => {
    const { project } = linkedProject("darwin");
    expect(acceptsFullGrammar(`cp src/a.ts '${NFC_CAFE}' && cat src/a.ts`, project)).toBe(true);
    expect(acceptsFullGrammar(`cp src/a.ts '${NFC_CAFE}' && cat '${NFD_CAFE}'`, project)).toBe(false);
    expect(acceptsFullGrammar("cp src/a.ts box && cat src/a.ts", project)).toBe(true);
  });
});

describe("C-BYP-6: writers ask for a hard-linked file and for anything under node_modules", () => {
  function hardLinkedProject(): GrammarProject {
    const { root, outside } = linkedProject("linux");
    writeFileSync(path.join(outside, "store.js"), "let a = 1;\n");
    linkSync(path.join(outside, "store.js"), path.join(root, "src", "vendored.js"));
    writeFileSync(path.join(outside, "hard.js"), "let b = 1;\n");
    linkSync(path.join(outside, "hard.js"), path.join(root, "src", "hard.js"));
    mkdirSync(path.join(root, "box"));
    writeFileSync(path.join(outside, "landing.ts"), "x\n");
    linkSync(path.join(outside, "landing.ts"), path.join(root, "box", "a.ts"));
    return diskGrammarProject(root, "linux");
  }

  it.each([
    "cp src/a.ts src/vendored.js", "eslint --fix src/hard.js", "prettier --write src/hard.js", "cp src/a.ts box", "cp src/a.ts box/",
    "touch src/hard.js", "rm src/hard.js", "mv src/a.ts src/hard.js", "cp src/hard.js src/c.js",
  ])("asks: %s", (command) => {
    expect(acceptsFullGrammar(command, hardLinkedProject())).toBe(false);
  });

  it("reads of a hard-linked file still run, and writers of ordinary files too", () => {
    const project = hardLinkedProject();
    expect(acceptsFullGrammar("cat src/hard.js", project)).toBe(true);
    expect(acceptsFullGrammar("cp src/a.ts src/b.ts", project)).toBe(true);
    expect(acceptsFullGrammar("eslint --fix src/a.ts", project)).toBe(true);
  });

  it.each([
    "cp src/a.ts node_modules/.pnpm/pkg@1.0.0/node_modules/pkg/index.js", "cp -R src node_modules/x", "touch node_modules/x",
    "mkdir -p node_modules/x", "rm node_modules/x/index.js", "mv src node_modules", "prettier --write node_modules", "eslint --fix sub/node_modules/x",
    "cp src/a.ts NODE_MODULES/x",
  ])("asks: %s", (command) => {
    expect(acceptsFullGrammar(command, linkedProject("darwin").project)).toBe(false);
  });

  it("reads under node_modules still run", () => {
    const { project } = linkedProject("darwin");
    expect(acceptsFullGrammar("cat node_modules/x/package.json", project)).toBe(true);
    expect(acceptsFullGrammar("ls node_modules", project)).toBe(true);
  });
});

describe("C-BYP-8: a task argument shaped like a URL asks", () => {
  const project = linkedProject("linux").project;
  const withScripts: GrammarProject = { ...project, hasScript: (name) => name === "test" };

  it.each([
    "npm test -- http:evil.example/x.ts", "npm test -- jsr:evil/mod", "npm test -- npm:evil-pkg", "pnpm test -- github:evil/repo",
    "yarn test -- https:evil.example/x.ts", "pytest jsr:x", "pytest http:evil.example/x.py", "bun test jsr:evil/mod", "npm test -- src:x/a.ts",
  ])("asks: %s", (command) => {
    expect(acceptsFullGrammar(command, withScripts)).toBe(false);
  });

  // Review round 3, F2: a pytest node id whose file part passes the path rules runs (`test_a.py::test_x`).
  it.each(["npm test -- src/a.ts", "npm test -- src/a.ts:12", "pytest src/test_a.py::test_x", "pytest test_a.py::test_x", "bun test src"])("runs: %s", (command) => {
    expect(acceptsFullGrammar(command, withScripts)).toBe(true);
  });
});

describe("R2-3: the task shapes Auto already runs", () => {
  const project = linkedProject("linux").project;
  const withScripts: GrammarProject = { ...project, hasScript: (name) => name === "test" };

  it.each([
    "bun test", "bun test src", "bun test src/a.test.ts", "pytest -s", "pytest -vv", "pytest --maxfail 1", "pytest -s -vv --maxfail 3 src",
    "go test -short ./...", "go test -cover ./...", "go test -count=1 ./...", "go test -run TestX -count=1 -race ./...",
    "cargo test --lib", "cargo test -q", "cargo test --lib -q --release",
  ])("runs: %s", (command) => {
    expect(acceptsFullGrammar(command, withScripts)).toBe(true);
  });

  it.each([
    "bun test -t x", "bun test --preload ./x.ts", "bun test ../x", "bun test -- src", "bun test '/abs'", "bun test ./x/...", "bun build",
    "pytest -vvv", "pytest --maxfail", "pytest --maxfail x", "pytest --maxfail=1",
    "go test -count= ./...", "go test -count=x ./...", "go test -count=1", "go build -short ./...", "go vet -cover ./...",
    "cargo build --lib", "cargo build -q", "cargo test -qq", "cargo test --lib --lib",
  ])("asks: %s", (command) => {
    expect(acceptsFullGrammar(command, withScripts)).toBe(false);
  });
});

describe("R2-4: punctuation and symbols inside quotes", () => {
  const project = linkedProject("linux").project;

  const GIT_MESSAGES = [
    "git commit -m \"fix: añade el precio en €\"", "git commit -m \"docs: ¿cómo instalar?\"", "git commit -m \"feat: login — validación\"",
    "git commit -m \"feat: a → b\"", "git commit -m \"chore: update…\"",
  ];

  it.each([
    ...GIT_MESSAGES.map((command) => command.replace("git commit -m", "echo")), "echo \"Listo ✅\"", "echo '«hola» · ¡vale·'",
    "cat 'src/a.ts'", "cat 'docs/guía.md'",
  ])("runs: %s", (command) => {
    expect(acceptsFullGrammar(command, project)).toBe(true);
  });

  it.each(GIT_MESSAGES)("git asks in Full (polish F1-F3): %s", (command) => {
    expect(acceptsFullGrammar(command, project)).toBe(false);
  });

  it.each([
    "echo 'a b'", "echo 'a b'", "echo 'a b'", "echo 'a‍b'", "echo 'a‮b'", "echo 'a\u0007b'", "echo 'ab'",
    "cat 'docs/→.md'", "cat 'docs/a€.md'", "touch 'src/x…'", "cat 'src／a.ts'",
  ])("asks: %j", (command) => {
    expect(acceptsFullGrammar(command, project)).toBe(false);
  });
});

describe("the whole Full decision (grammar and classifier) for this round's controls", () => {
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
    "bun test", "bun test src", "pytest -s", "pytest -vv", "pytest --maxfail 1", "go test -short ./...", "go test -cover ./...",
    "go test -count=1 ./...", "cargo test --lib", "cargo test -q", "echo \"Listo ✅\"",
  ])("runs: %s", (command) => {
    expect(decideFull(command)).toBe("run");
  });

  it.each(["git commit -m \"fix: añade el precio en €\"", "git commit -m \"docs: ¿cómo instalar?\"", "git commit -m \"feat: a → b\""])(
    "git asks in Full (polish F1-F3): %s",
    (command) => {
      expect(decideFull(command)).toBe("ask");
    },
  );
});
