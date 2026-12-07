/**
 * Project tasks in Full mode's closed grammar (full-grammar.ts): the project's own tests, linters and
 * builds, in exact shapes. A package.json script runs only when it exists (pnpm and yarn run a binary
 * of that name when it does not); `test` may take project paths after `--` and nothing else. bun takes
 * `bun run <script>` and `bun test` with project paths (review R2-3: it runs the project's test files
 * like `npm test`); `bun build` is its own bundler and asks. A Make target must be a literal target of
 * the project's Makefile, with no flag and no variable. pytest, go test and cargo test take a few
 * enumerated flags (review R1-2, R2-3: the spellings Auto's safe list already vetted). A path handed to
 * a task never looks like a URL (review C-BYP-8: `npm test -- http:host/x.ts`).
 */
import type { GrammarProject } from "./full-grammar-paths.js";
import type { GrammarWord } from "./full-grammar-scan.js";
import { argumentLeavesProject, isLineFilter, looksLikeUrl } from "./task-args.js";

/** package.json script names: `build`, `test:unit`, `lint-fix`. */
const SCRIPT_NAME = /^[A-Za-z0-9_][\w:.-]*$/u;
/** Make targets as written in a rule (`test`, `build-all`). */
export const MAKE_TARGET = /^[A-Za-z0-9_][\w.-]*$/u;
/** go test -count N. */
const COUNT = /^[0-9]{1,6}$/u;
/** go test -count=N, the spelling Auto's safe list takes (review R2-3). */
const COUNT_GLUED = /^-count=[0-9]{1,6}$/u;
/** The whole module, or one folder of it and everything below (`./pkg/...`). */
const GO_PATTERN = /^\.\/(?:(.+)\/)?\.\.\.$/u;

/** Script shorthands each package manager reads as "run this script" (when it exists). */
const SHORTHANDS: Readonly<Record<string, ReadonlySet<string>>> = {
  npm: new Set(["test"]),
  pnpm: new Set(["test", "lint", "build", "typecheck", "check", "format"]),
  // `yarn check` is yarn 1's own command (it verifies node_modules), not the script.
  yarn: new Set(["test", "lint", "build", "typecheck", "format"]),
  // `bun test` and `bun build` are bun's own test runner and bundler (bunTest; build asks).
  bun: new Set(["lint", "typecheck", "check", "format"]),
};
/** `npm test -- src/a.test.ts`: only the test shorthand passes project paths on, and only for these managers. */
const PASSES_PATHS = new Set(["npm", "pnpm", "yarn"]);

const CARGO_TASKS = new Set(["test", "build", "check", "clippy", "fmt"]);
const CARGO_FLAGS: Readonly<Record<string, ReadonlySet<string>>> = {
  test: new Set(["--release", "--workspace", "--lib", "-q"]),
  build: new Set(["--release", "--workspace"]),
  check: new Set(["--workspace"]),
  clippy: new Set(["--workspace"]),
  fmt: new Set(["--check"]),
};
/** What `cargo test -- …` may pass to the test binary. */
const CARGO_TEST_PASSTHROUGH = "--nocapture";
const GO_TASKS = new Set(["test", "build", "vet"]);
const GO_TEST_SWITCHES = new Set(["-v", "-race", "-short", "-cover"]);
const PYTEST_SWITCHES = new Set(["-q", "-v", "-vv", "-s", "-x", "--lf", "--tb=short", "--tb=line", "--tb=no"]);
const PYTEST_TB = new Set(["short", "line", "no"]);
/** pytest -k/-m expressions (C rebuild ~14:10): names, spaces, dots and parentheses; never `@` (an argfile). */
const PYTEST_EXPRESSION = /^[A-Za-z0-9_ .()]+$/u;
/** One name of a pytest node id after `::` (review F2): `test_a`, `TestX`, `test_a[x-1.5]` (quoted: `[` is not bare). */
const NODE_NAME = /^[A-Za-z0-9_]+(\[[A-Za-z0-9_.-]+\])?$/u;

/** Checks a path operand against the project (and the chain's earlier copy destinations). */
export type TaskPathCheck = (word: GrammarWord) => boolean;

/**
 * A path handed to a task: no `@` anywhere (pytest reads `@file` as more arguments, and a package
 * script may be pytest), not shaped like a URL (`jsr:mod`), no piece after `=`, `:` or `,` that is
 * absolute, under `~` or climbs (`src/a=/abs`), and passes the project check.
 */
const taskPathOk = (word: GrammarWord, pathOk: TaskPathCheck): boolean =>
  !word.value.includes("@") && !looksLikeUrl(word.value) && !argumentLeavesProject(word.value) && pathOk(word);

/** `src/a.test.ts`, or a `file:line` filter (review F2: `a.test.ts:42`) whose file is an existing regular file. */
function passedPathOk(word: GrammarWord, project: GrammarProject, pathOk: TaskPathCheck): boolean {
  if (word.quoted || !isLineFilter(word.value)) return taskPathOk(word, pathOk);
  const file = { value: word.value.slice(0, word.value.lastIndexOf(":")), quoted: false };
  return taskPathOk(file, pathOk) && project.entryKind(file.value) === "file";
}

const plain = (words: readonly GrammarWord[]): readonly string[] | undefined =>
  words.every((word) => !word.quoted) ? words.map((word) => word.value) : undefined;

const textOk = (word: GrammarWord | undefined): boolean => word !== undefined && word.value !== "" && !word.value.startsWith("-");
const isDoubleDash = (word: GrammarWord): boolean => !word.quoted && word.value === "--";

/** Unquoted project paths, at least one (what follows `npm test --`). */
const passedPaths = (words: readonly GrammarWord[], project: GrammarProject, pathOk: TaskPathCheck): boolean =>
  words.length > 0 && words.every((word) => !word.quoted && passedPathOk(word, project, pathOk));

/** `bun test [project paths]`: unquoted, no flags, no `file:line` (review R2-3). */
const bunTest = (words: readonly GrammarWord[], pathOk: TaskPathCheck): boolean =>
  words.every((word) => !word.quoted && taskPathOk(word, pathOk));

function packageScript(manager: string, words: readonly GrammarWord[], project: GrammarProject, pathOk: TaskPathCheck): boolean {
  const split = words.findIndex(isDoubleDash);
  const own = plain(split < 0 ? words : words.slice(0, split));
  if (own === undefined) return false;
  const [first = "", second, ...rest] = own;
  if (manager === "bun" && first === "test" && split < 0) return bunTest(words.slice(1), pathOk);
  if (split >= 0) return PASSES_PATHS.has(manager) && first === "test" && own.length === 1 && project.hasScript(first) && passedPaths(words.slice(split + 1), project, pathOk);
  if (first === "run") return second !== undefined && rest.length === 0 && SCRIPT_NAME.test(second) && project.hasScript(second);
  return second === undefined && SHORTHANDS[manager]?.has(first) === true && project.hasScript(first);
}

function cargoTask(args: readonly string[]): boolean {
  const split = args.indexOf("--");
  const [sub = "", ...rest] = split < 0 ? args : args.slice(0, split);
  const passed = split < 0 ? undefined : args.slice(split + 1);
  if (passed !== undefined && (sub !== "test" || passed.length !== 1 || passed[0] !== CARGO_TEST_PASSTHROUGH)) return false;
  const allowed = CARGO_FLAGS[sub];
  return CARGO_TASKS.has(sub) && allowed !== undefined && rest.every((arg) => allowed.has(arg)) && new Set(rest).size === rest.length;
}

/** `./...`, or `./dir/...` whose folder passes the path check. */
function goPatternOk(word: GrammarWord, pathOk: TaskPathCheck): boolean {
  const match = word.quoted ? null : GO_PATTERN.exec(word.value);
  if (match === null) return false;
  const folder = match[1];
  return folder === undefined || pathOk({ value: folder, quoted: false });
}

/** go test's flags before the pattern: -v, -race, -short, -cover, -run TEXT, -count N, -count=N. */
function goTestFlagsOk(words: readonly GrammarWord[]): boolean {
  for (let i = 0; i < words.length; i += 1) {
    const word = words[i];
    if (word === undefined || word.quoted) return false;
    if (GO_TEST_SWITCHES.has(word.value) || COUNT_GLUED.test(word.value)) continue;
    const value = words[i + 1];
    if (word.value === "-run" && textOk(value)) i += 1;
    else if (word.value === "-count" && value !== undefined && !value.quoted && COUNT.test(value.value)) i += 1;
    else return false;
  }
  return true;
}

/** `go test|build|vet [test flags] PATTERN`: one package pattern, last; flags only for go test. */
function goTask(words: readonly GrammarWord[], pathOk: TaskPathCheck): boolean {
  const [sub, ...rest] = words;
  const pattern = rest.at(-1);
  if (sub === undefined || sub.quoted || !GO_TASKS.has(sub.value) || pattern === undefined || !goPatternOk(pattern, pathOk)) return false;
  const flags = rest.slice(0, -1);
  return sub.value === "test" ? goTestFlagsOk(flags) : flags.length === 0;
}

/** The value after pytest's --tb, --maxfail, -k or -m. */
function pytestValueOk(flag: string, value: GrammarWord | undefined): boolean {
  if (flag === "--tb") return value !== undefined && !value.quoted && PYTEST_TB.has(value.value);
  if (flag === "--maxfail") return value !== undefined && !value.quoted && COUNT.test(value.value);
  return (flag === "-k" || flag === "-m") && value !== undefined && PYTEST_EXPRESSION.test(value.value);
}

/** A pytest operand: a project path, or a node id `path::name[::name…]` whose path part passes the same check. */
function pytestOperandOk(word: GrammarWord, pathOk: TaskPathCheck): boolean {
  const [file = "", ...names] = word.value.split("::");
  if (names.length === 0) return taskPathOk(word, pathOk);
  return file !== "" && names.every((name) => NODE_NAME.test(name)) && taskPathOk({ value: file, quoted: word.quoted }, pathOk);
}

/** `pytest [-q|-v|-vv|-s|-x|--lf|--tb=…] [-k TEXT] [-m TEXT] [--tb short|line|no] [--maxfail N] [paths]`. */
function pytestTask(words: readonly GrammarWord[], pathOk: TaskPathCheck): boolean {
  for (let i = 0; i < words.length; i += 1) {
    const word = words[i];
    if (word === undefined) return false;
    if (!word.value.startsWith("-")) {
      if (!pytestOperandOk(word, pathOk)) return false;
      continue;
    }
    if (word.quoted) return false;
    if (PYTEST_SWITCHES.has(word.value)) continue;
    const value = words[i + 1];
    const valueOk = pytestValueOk(word.value, value);
    if (!valueOk) return false;
    i += 1;
  }
  return true;
}

const makeTask = (args: readonly string[], project: GrammarProject): boolean =>
  args.length === 1 && MAKE_TARGET.test(args[0] ?? "") && project.hasMakeTarget(args[0] ?? "");

/** Names this module decides; any other name is not a task. */
export const TASK_RUNNERS = new Set(["npm", "pnpm", "yarn", "bun", "cargo", "go", "pytest", "make"]);

/** Whether a segment is one of the project-task shapes. `pathOk` checks path operands (pytest, `npm test --`, go's `./dir/...`). */
export function isGrammarTask(name: string, words: readonly GrammarWord[], project: GrammarProject, pathOk: TaskPathCheck): boolean {
  switch (name) {
    case "pytest":
      return pytestTask(words, pathOk);
    case "go":
      return goTask(words, pathOk);
    case "npm": case "pnpm": case "yarn": case "bun":
      return packageScript(name, words, project, pathOk);
    default:
      break;
  }
  const args = plain(words);
  if (args === undefined) return false;
  if (name === "cargo") return cargoTask(args);
  return name === "make" && makeTask(args, project);
}
