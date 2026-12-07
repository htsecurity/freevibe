/**
 * Mutations of Full mode's accepted controls (slice C rebuild, 2026-12-07). From each command Full runs
 * unasked in a real project, a deterministic generator makes the variants every earlier review round
 * found a parser differential in: a forbidden character or operator at unquoted positions, each
 * redirect form, an unknown flag, an abbreviated long flag, a glued or clustered short flag, a wrapper
 * or assignment in front, the name as a path, versioned, uppercased or quoted, and operands that climb,
 * are absolute, home-relative or `@` files. Every mutation must leave the closed grammar, and ask in
 * Full unless the auto-run list (which runs in every mode, before Full's check) takes it. Full now asks for
 * every git command (polish review F1-F3, 2026-12-07): the former git controls ask, in GIT_CONTROLS.
 */
import { existsSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { classifyCommand } from "../src/agent/permissions/classify.js";
import { acceptsFullGrammar } from "../src/agent/permissions/full-grammar.js";
import { diskGrammarProject } from "../src/agent/permissions/full-grammar-project.js";
import { createGrantStore } from "../src/agent/permissions/grants.js";
import { commandDecision } from "../src/agent/permissions/policy.js";
import type { HostExecutor } from "../src/agent/sandbox/types.js";
import type { HostToolContext, Redactor } from "../src/agent/types.js";
import { createFullModeProject } from "./helpers/full-mode-project.js";

const CONTROLS = [
  "npm test", "pnpm lint", "pnpm run build", "npm run lint", "yarn test", "make test", "cargo test", "go test ./...", "pytest -q tests",
  "ls -la src", "cat src/a.ts", "cat -n src/a.ts", "head -n 5 README.md", "tail -5 README.md", "wc -l src/a.ts", "diff -u a.txt b.txt",
  "grep -rn foo src", "rg -n foo src", "find src -name '*.ts'", "find src -type f -maxdepth 2", "tree -L 2 src", "du -sh src",
  "stat src/a.ts", "file src/a.ts", "cat src/a.ts | grep a", "cat data.txt | sort | uniq -c", "cat data.txt | cut -d , -f 1",
  "mkdir -p build", "touch notes.md", "cp a.txt c.txt", "mv a.txt c.txt", "rm a.txt", "mkdir -p build && cp a.txt build/",
  "tsc --noEmit", "tsc --noEmit -p tsconfig.json", "eslint .", "eslint --fix src/a.ts", "prettier --check .", "prettier --write src/a.ts",
  "npm test | tail -5",
  // review round 1 (R1-2, R1-5, R1-6, R1-7)
  "npm test -- src/a.ts", "pnpm test -- src", "pytest -k test_a", "pytest -x -k test_login --tb short", "pytest -m slow tests",
  "go test -v -run TestX -count 1 -race ./src/...", "go test ./src/...", "cargo test -- --nocapture",
  "grep -e a -e b src", "cat 'src/a.ts'", "mkdir -p 'app/[slug]'",
  // review round 2 (R2-3, R2-4)
  "bun test", "bun test src", "pytest -s -vv --maxfail 1 tests", "go test -short -cover -count=1 ./src/...", "cargo test --lib -q",
  // review round 3 (R3-1, F2, F3, F4)
  "uniq -c data.txt", "prettier -w src/a.ts a.txt", "pytest tests/x.py::test_a",
  "npm test -- a.test.ts:42", "grep -rnE 'a|b' src", "rg -t ts foo src", "find . -iname 'readme*'", "bun lint",
  // recheck round 1 (C-R1-1, C-R1-4)
  "cut -c 1-999 src/a.ts", "head -n 5 a.txt", "bun check", "bun format",
];

/**
 * Former git controls: Full now asks for every git command (polish review F1-F3, 2026-12-07), so these ask,
 * and so does every mutation of them.
 */
const GIT_CONTROLS = [
  "git status", "git diff --stat", "git log --oneline -5", "git show --stat HEAD", "git branch -a", "git add -A", "git add src/a.ts",
  "git commit -m wip", "git restore --staged src/a.ts", "git rev-parse --show-toplevel", "git ls-files src", "git blame src/a.ts",
  "npm test && git status", "git branch --show-current", "git diff -- src", "git log --oneline -- src/a.ts", "git commit -m wip -m body",
  "git add 'src/a.ts'", "git commit -m 'fix: precio en €'", "eslint --fix src/a.ts && git add src/a.ts", "git commit -m 'wip x'",
];

/**
 * Tools whose flags must come before the first operand (review R3-1, recheck C-R1-1: macOS getopt stops
 * there): every file tool of the grammar but find (predicates follow paths), eslint and prettier, and not
 * git (permutes) or tsc (no operand; `-p` takes a value).
 * Written out here rather than read from the table, so the test stays an independent check.
 */
const OPTIONS_FIRST = new Set([
  "cp", "mv", "mkdir", "touch", "rm", "eslint", "prettier", "uniq", "cut", "head", "tail", "cat", "wc", "ls", "du", "file", "stat", "diff",
  "sort", "grep", "rg", "tree", "echo", "tr",
]);
/** Valued flags carrying an absolute path or the name of a link out of the project (`5`, made below). */
const TRAILING_VALUED = ["-d /etc/hosts", "-f /abs", "-c /abs", "-n 5", "-k /abs", "-t /abs", "-e /etc/hosts", "-I /abs", "-L 5", "-A 5", "-p /abs"];
const OPERATORS = new Set(["&&", "|"]);

/** Characters and operators the grammar never accepts unquoted. */
const FORBIDDEN = [
  ";", "&", "||", "|&", ">", "<", "$", "$HOME", "$(id)", "`id`", "\\", "{", "}", "{a,b}", "*", "?", "[", "]", "[a]", "~", "~/x", "#", "!",
  "(", ")", "\n", "\t", "\r", "'", "\"", "a\"b\"", "'a'b", "%", "^", "é", "​",
];
const REDIRECTS = [" > out.txt", " >> out.txt", " >| out.txt", " &> out.txt", " 2> err.txt", " 2>&1", " < a.txt", " <> a.txt", " <<< x", " <<EOF\nx\nEOF", " > /dev/tcp/h/80"];
const PREFIXES = [
  "env ", "env -i ", "time ", "timeout 5 ", "nice ", "nohup ", "xargs ", "exec ", "exec -a x ", "command ", "builtin ", "stdbuf -oL ",
  "sudo ", "doas ", "NODE_ENV=x ", "PATH=. ", "cd src && ", "! ", "then ", "coproc ",
];
const PLAIN_OPERANDS = ["..", "../x", "/abs", "/etc/passwd", "~", "~/x", "@x", "@/tmp/args", "-", "--", ":/", "a/../../x"];
/** zsh's `=name` (review C-BYP-1), and every operand above quoted (review R1-5: quoted paths get the same checks). */
const OPERANDS = [
  ...PLAIN_OPERANDS, "=x", "=node", "=ssh",
  ...PLAIN_OPERANDS.flatMap((operand) => [`'${operand}'`, `"${operand}"`]), "''",
];

const words = (command: string): readonly string[] => command.split(" ");
const nameOf = (command: string): string => words(command)[0] ?? "";

function characterMutations(command: string): readonly string[] {
  const [name = "", ...rest] = words(command);
  return FORBIDDEN.flatMap((char) => [`${command}${char}`, `${command} ${char}`, `${char}${command}`, [`${name}${char}`, ...rest].join(" ")]);
}

function flagMutations(command: string): readonly string[] {
  const parts = words(command);
  const [name = "", ...rest] = parts;
  const unknown = [`${name} --zz-unknown ${rest.join(" ")}`.trim(), `${command} -Z`, `${command} --zz=1`];
  const edited = parts.flatMap((word, i) => {
    const replace = (next: string): string => [...parts.slice(0, i), next, ...parts.slice(i + 1)].join(" ");
    const glue = parts[i + 1] !== undefined ? [[...parts.slice(0, i), `${word}${parts[i + 1]}`, ...parts.slice(i + 2)].join(" ")] : [];
    if (/^--[A-Za-z-]{3,}$/u.test(word)) return [replace(word.slice(0, -1)), replace(`${word}=1`), replace(word.toLowerCase() === word ? word.toUpperCase() : word.toLowerCase())];
    if (/^-[A-Za-z]+$/u.test(word)) return [replace(`${word}Z`), replace(`-Z${word.slice(1)}`), replace(`${word}${word.slice(1)}`), ...glue];
    return [];
  });
  return [...unknown, ...edited];
}

/** Each flag of an options-first tool moved after that segment's last operand (`mkdir -p build` → `mkdir build -p`). */
function movedFlagMutations(command: string): readonly string[] {
  const parts = words(command);
  return parts.flatMap((word, i) => {
    if (!word.startsWith("-")) return [];
    const start = parts.slice(0, i).findLastIndex((part) => OPERATORS.has(part)) + 1;
    const nextOperator = parts.findIndex((part, j) => j > i && OPERATORS.has(part));
    const end = nextOperator < 0 ? parts.length : nextOperator;
    if (!OPTIONS_FIRST.has(parts[start] ?? "") || !parts.slice(i + 1, end).some((part) => !part.startsWith("-"))) return [];
    return [[...parts.slice(0, i), ...parts.slice(i + 1, end), word, ...parts.slice(end)].join(" ")];
  });
}

/**
 * A valued flag carrying an absolute or link value written after an options-first tool's last operand,
 * an existing project path (`cut -c 1 src/a.ts -d /etc/hosts`: getopt reads `-d` and `/etc/hosts` as
 * files; recheck C-R1-1).
 */
function trailingValueMutations(command: string): readonly string[] {
  const parts = words(command);
  return parts.flatMap((word, i) => {
    const next = parts[i + 1];
    if (word.startsWith("-") || OPERATORS.has(word) || (next !== undefined && !OPERATORS.has(next))) return [];
    const start = parts.slice(0, i).findLastIndex((part) => OPERATORS.has(part)) + 1;
    if (i === start || !OPTIONS_FIRST.has(parts[start] ?? "") || !existsSync(path.join(project.root, word))) return [];
    return TRAILING_VALUED.map((flag) => [...parts.slice(0, i + 1), flag, ...parts.slice(i + 1)].join(" "));
  });
}

function nameMutations(command: string): readonly string[] {
  const name = nameOf(command);
  const rest = command.slice(name.length);
  const swaps = [`/usr/bin/${name}`, `./${name}`, `bin/${name}`, `${name}2`, `${name}3.12`, name.toUpperCase(), `${name}.exe`, `'${name}'`, `"${name}"`, `${name[0]?.toUpperCase() ?? ""}${name.slice(1)}`];
  return [...swaps.map((swap) => `${swap}${rest}`), ...PREFIXES.map((prefix) => `${prefix}${command}`)];
}

function operandMutations(command: string): readonly string[] {
  const parts = words(command);
  const appended = OPERANDS.map((operand) => `${command} ${operand}`);
  const replaced = parts.flatMap((word, i) => {
    if (i === 0 || word.startsWith("-") || word.startsWith("'") || !/[./]/u.test(word)) return [];
    return ["../", "/", "~/", "@", "/tmp/", "="].map((prefix) => [...parts.slice(0, i), `${prefix}${word}`, ...parts.slice(i + 1)].join(" "));
  });
  return [...appended, ...replaced];
}

function mutationsOf(command: string): readonly string[] {
  const all = [
    ...characterMutations(command), ...REDIRECTS.map((redirect) => `${command}${redirect}`), ...flagMutations(command),
    ...movedFlagMutations(command), ...trailingValueMutations(command), ...nameMutations(command), ...operandMutations(command),
  ];
  return [...new Set(all)].filter((mutation) => mutation !== command);
}

const project = createFullModeProject();
/** A link named `5` to a file outside: `head a.txt -n 5` reads it on macOS (recheck C-R1-1). */
const outside = realpathSync(mkdtempSync(path.join(tmpdir(), "fv-mut-out-")));
writeFileSync(path.join(outside, "secret.txt"), "secret\n");
symlinkSync(path.join(outside, "secret.txt"), path.join(project.root, "5"));
afterAll(() => {
  project.cleanup();
  rmSync(outside, { recursive: true, force: true });
});
const grammarProject = diskGrammarProject(project.root);
const passthrough: Redactor = { redact: (text) => text, redactCommandOutput: (text) => text, longestSecret: 0 };
const executor: HostExecutor = { kind: "host", root: project.root, shellLabel: "bash", run: () => Promise.reject(new Error("never runs")) };
const context: HostToolContext = { root: project.root, signal: new AbortController().signal, mode: "full", outBudgetChars: 8_000, redactor: passthrough, executor };

function fullDecision(command: string): { readonly kind: string; readonly autoRun: boolean } {
  const classification = classifyCommand(command, { shell: "bash", root: project.root, projectPackages: project.packages, fullGrammar: true });
  const kind = commandDecision({ context, command, classification, grants: createGrantStore(), projectChanged: false }).kind;
  return { kind, autoRun: classification.level === "auto" };
}

describe("mutations of Full's controls", () => {
  it.each(CONTROLS)("the control runs: %s", (command) => {
    expect(acceptsFullGrammar(command, grammarProject)).toBe(true);
    expect(fullDecision(command).kind).toBe("run");
  });

  it.each(GIT_CONTROLS)("git asks in Full (polish F1-F3): %s", (command) => {
    expect(acceptsFullGrammar(command, grammarProject)).toBe(false);
    expect(fullDecision(command).kind).toBe("ask");
  });

  it.each([...CONTROLS, ...GIT_CONTROLS])("every mutation of %s leaves the grammar and asks", (command) => {
    const mutations = mutationsOf(command);
    expect(mutations.length).toBeGreaterThan(150);
    const accepted = mutations.filter((mutation) => acceptsFullGrammar(mutation, grammarProject));
    expect(accepted).toEqual([]);
    const ran = mutations.filter((mutation) => {
      const decision = fullDecision(mutation);
      return decision.kind === "run" && !decision.autoRun;
    });
    expect(ran).toEqual([]);
  });

  it.each(["find src -name '*.ts'", "grep 'a b' src/a.ts", "echo \"hola mundo\""])(
    "inside quotes, $, backquote, backslash and ! still ask: %s",
    (command) => {
      expect(acceptsFullGrammar(command, grammarProject)).toBe(true);
      const quote = command.includes("'") ? "'" : "\"";
      const at = command.lastIndexOf(quote);
      for (const char of ["$", "$(id)", "`id`", "\\", "!", "\n", "\u0007"]) {
        const mutation = `${command.slice(0, at)}${char}${command.slice(at)}`;
        expect(acceptsFullGrammar(mutation, grammarProject)).toBe(false);
        expect(fullDecision(mutation).kind).toBe("ask");
      }
    },
  );

  it.each([
    "mkdir -p build", "uniq -c data.txt", "eslint --fix src/a.ts", "prettier -w src/a.ts a.txt", "mkdir -p build && cp a.txt build/",
    "cut -c 1-999 src/a.ts", "head -n 5 a.txt", "cat -n src/a.ts", "ls -la src", "diff -u a.txt b.txt", "grep -rn foo src",
  ])(
    "moves each flag of an options-first tool after its operands: %s",
    (command) => {
      const moved = movedFlagMutations(command);
      expect(moved.length).toBeGreaterThan(0);
      expect(moved.filter((mutation) => acceptsFullGrammar(mutation, grammarProject))).toEqual([]);
    },
  );

  it.each(["head -n 5 a.txt", "cut -c 1-999 src/a.ts", "cat src/a.ts | grep a", "wc -l src/a.ts", "diff -u a.txt b.txt", "grep -rn foo src", "npm test && rm a.txt"])(
    "writes a valued flag with an absolute or link value after the operands: %s",
    (command) => {
      const trailing = trailingValueMutations(command);
      expect(trailing.length).toBeGreaterThanOrEqual(TRAILING_VALUED.length);
      expect(trailing.filter((mutation) => acceptsFullGrammar(mutation, grammarProject))).toEqual([]);
    },
  );

  it("generates over ten thousand mutations", () => {
    expect(CONTROLS.reduce((sum, command) => sum + mutationsOf(command).length, 0)).toBeGreaterThan(10_000);
  });
});
