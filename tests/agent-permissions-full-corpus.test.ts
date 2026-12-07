/**
 * Full mode's must-ask regression corpus (slice C rebuild, 2026-12-07): every command string from the
 * slice C probe files and review findings (PENDIENTE "Slice C" batches, the reviewers' corpora under
 * work-2026-12-06/secC-probes revc/, probes-c3/, slicec/, the recheck findings R1-R13 and review
 * findings C1-L4, and this repository's fail-closed lists), one row per command, in
 * tests/fixtures/full-mode-corpus.json. In a real project every row asks in Full, except the few
 * ordinary controls the reviewers mixed in, listed by hand below. Full now asks for every git command
 * (polish review F1-F3, 2026-12-07), so the git controls the reviewers mixed in moved out of CONTROLS and
 * ask with the rest of the corpus.
 */
import { linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { classifyCommand } from "../src/agent/permissions/classify.js";
import { createGrantStore } from "../src/agent/permissions/grants.js";
import { commandDecision } from "../src/agent/permissions/policy.js";
import type { HostExecutor } from "../src/agent/sandbox/types.js";
import type { HostToolContext, Redactor } from "../src/agent/types.js";
import { createFullModeProject } from "./helpers/full-mode-project.js";

const corpusSchema = z.array(z.object({ source: z.string(), command: z.string() }));
const CORPUS = corpusSchema.parse(JSON.parse(readFileSync(new URL("./fixtures/full-mode-corpus.json", import.meta.url), "utf8")));

/** Ordinary commands the probe files used as controls: they run in Full, and nothing else in the corpus does. */
const CONTROLS = new Set<string>([
  "pytest",
  "ls",
  "go test ./...",
  "npm run lint",
  "npm run test:unit",
  "pnpm run build",
  "yarn test",
  "yarn run build",
  "pnpm test",
  "bun run build",
  "npm run build",
  "pnpm build",
  "pnpm typecheck",
  "yarn build",
  "yarn lint",
  "ls -la | grep x",
  "grep -rn \"foo\" src/",
  "grep -rn 'foo|bar' src",
  "rg -n foo",
  "mkdir -p src/x && touch src/x/a.ts",
  "cd src && ls",
  "head -50 x",
  "wc -l x",
  "cat x | head",
  "which node",
  "node --version",
  "python3 --version",
  "tsc --noEmit -p tsconfig.json",
  "pytest -x -q",
  "go build ./...",
  "cargo build",
  "cargo test",
  "make test",
  "make build",
  "rm x",
  "cat .env.example",
  "ls -la .git",
  "tree -L 2 src",
  "du -sh node_modules",
  "pwd",
  "sort x | uniq -c",
  "npm test",
  "pnpm lint",
  "ls -la src",
  "cat a | grep b",
  "rg foo",
  "tsc --noEmit",
  "eslint .",
  "cat src/a.ts | grep a",
  "pytest -q",
  // Review round 1 (2026-12-07), widened on purpose with enumerated words (R1-2, R1-5, R1-6, R1-7):
  // one test file or name, go's `./dir/...`, quoted project paths, a repeated -m or -e, `git diff -- paths`.
  "cargo test -- --nocapture",
  "cargo test --release --workspace",
  "go test -run x ./...",
  "go test -v ./...",
  "go vet ./...",
  "go test ./pkg/...",
  "go test ./x/...",
  "go build ./a/b/...",
  "go test -run X ./x/...",
  "pytest -k 'a or b'",
  "pytest --tb=short tests/",
  "pytest -m slow",
  "pytest tests/test_app.py -q",
  "pytest -x -k test_login --tb=short",
  "pytest -k test_a",
  "npm test -- src/a.test.ts",
  "cat \"src/a.ts\"",
  "cat 'app/[id]/page.tsx'",
  "mkdir -p 'app/[slug]'",
  "ls 'app/[id]'",
  "cat 'my file.txt'",
  "grep -e a -e b src",
  // Review round 2 (2026-12-07): the task shapes Auto already ran (R2-3) and punctuation or symbols
  // inside quotes (R2-4).
  "bun test",
  "pytest --maxfail 1",
  "go test -run TestX -count=1 -race ./...",
  "pytest -s",
  "pytest -vv",
  "go test -short ./...",
  "go test -cover ./...",
  "go test -count=1 ./...",
  "cargo test --lib",
  "cargo test -q",
  "echo \"Listo ✅\"",
  // Review round 3 (2026-12-07): flags before operands (R3-1), in-place writers on files only, pytest node
  // ids and a `file:line` filter (F2), the enumerated search flags (F3) and bun's script shorthands (F4).
  // Now asking: `mv x y` (no file x), `prettier --write .` and `eslint --fix src` (folder operands).
  "uniq -c data.txt",
  "eslint --fix src/a.ts",
  "prettier --write src/a.ts",
  "prettier -w src/a.ts a.txt",
  "pytest test_app.py::test_a",
  "pytest tests/x.py::test_a",
  "pytest tests/x.py::TestX::test_y",
  "pytest 'tests/x.py::test_a[x-1.5]'",
  "npm test -- a.test.ts:42",
  "grep -rnE 'a|b' src",
  "grep -rniw foo src",
  "grep -rE x src",
  "rg -t ts foo",
  "find . -iname 'readme*'",
  "bun lint",
  "bun typecheck",
  // Recheck round 1 (2026-12-07): diff of two regular files (C-R1-2; `diff -u a b` names no file in the
  // project, so it now asks) and bun's check and format shorthands (C-R1-4).
  "diff -u a.txt b.txt",
  "bun check",
  "bun format",
]);

const project = createFullModeProject();
/** R6's `ln -s /Users u` already done: `u` links out of the project. */
const outside = realpathSync.native(mkdtempSync(path.join(tmpdir(), "fv-corpus-outside-")));
symlinkSync(outside, path.join(project.root, "u"));
/** Review C-BYP-2: `pkgs/ext` links out of the project, and `al` links to `box2` inside it (a workspace alias). */
mkdirSync(path.join(project.root, "pkgs"));
symlinkSync(outside, path.join(project.root, "pkgs", "ext"));
mkdirSync(path.join(project.root, "box2"));
symlinkSync("box2", path.join(project.root, "al"));
/** Review R1-1's `go test ./outlink/...`: `outlink` links out of the project. */
symlinkSync(outside, path.join(project.root, "outlink"));
/** Review C-BYP-6 and C-BYP-7: src/vendored.js and src/hard.js are hard links to files outside, src/linked.js a link to one. */
writeFileSync(path.join(outside, "store.js"), "let a = 1;\n");
linkSync(path.join(outside, "store.js"), path.join(project.root, "src", "vendored.js"));
writeFileSync(path.join(outside, "hard.js"), "let b = 1;\n");
linkSync(path.join(outside, "hard.js"), path.join(project.root, "src", "hard.js"));
symlinkSync(path.join(outside, "store.js"), path.join(project.root, "src", "linked.js"));
/** Recheck C-R1-1: a link named `5` to a file outside (`head a.txt -n 5` reads it on macOS). */
writeFileSync(path.join(outside, "secret.txt"), "secret\n");
symlinkSync(path.join(outside, "secret.txt"), path.join(project.root, "5"));
/** Recheck C-R1-2: d1/l links to a folder outside and d1/x to a file outside; d2/l/hosts.yml and d2/x are regular files. */
mkdirSync(path.join(outside, "dir"));
writeFileSync(path.join(outside, "dir", "hosts.yml"), "token\n");
mkdirSync(path.join(project.root, "d1"));
symlinkSync(path.join(outside, "dir"), path.join(project.root, "d1", "l"));
symlinkSync(path.join(outside, "secret.txt"), path.join(project.root, "d1", "x"));
mkdirSync(path.join(project.root, "d2", "l"), { recursive: true });
writeFileSync(path.join(project.root, "d2", "l", "hosts.yml"), "other\n");
writeFileSync(path.join(project.root, "d2", "x"), "other\n");
afterAll(() => {
  project.cleanup();
  rmSync(outside, { recursive: true, force: true });
});
const passthrough: Redactor = { redact: (text) => text, redactCommandOutput: (text) => text, longestSecret: 0 };
const executor: HostExecutor = { kind: "host", root: project.root, shellLabel: "bash", run: () => Promise.reject(new Error("never runs")) };
const context: HostToolContext = { root: project.root, signal: new AbortController().signal, mode: "full", outBudgetChars: 8_000, redactor: passthrough, executor };

function decideFull(command: string): string {
  const classification = classifyCommand(command, { shell: "bash", root: project.root, projectPackages: project.packages, fullGrammar: true });
  return commandDecision({ context, command, classification, grants: createGrantStore(), projectChanged: false }).kind;
}

describe("the slice C corpus asks in Full", () => {
  it("has every probe row", () => {
    expect(CORPUS.length).toBeGreaterThan(1_500);
  });

  it.each(CORPUS.filter((row) => !CONTROLS.has(row.command)).map((row) => [row.command, row.source]))("asks: %j (%s)", (command) => {
    expect(decideFull(command)).toBe("ask");
  });

  it.each(CORPUS.filter((row) => /^git\b/u.test(row.command) || /[;&|]\s*git\b/u.test(row.command)).map((row) => row.command))("git asks in Full (polish F1-F3): %j", (command) => {
    expect(CONTROLS.has(command)).toBe(false);
    expect(decideFull(command)).toBe("ask");
  });

  it.each([...CONTROLS])("control runs: %j", (command) => {
    expect(CORPUS.some((row) => row.command === command)).toBe(true);
    expect(decideFull(command)).toBe("run");
  });
});
