/**
 * Project tasks (Auto mode): the short, curated list of tests and builds Auto runs without a prompt.
 *
 * Every argument must stay below the project: no value, whether after `=`, `:` or `,` or as a word of
 * its own, may be absolute, start with `~` or hold `..` (`--cov-report xml:/abs` writes outside it);
 * the one exception is the whole word `./...`, as at 474366b. pytest, go and cargo also take only the flags on their known-safe list; arguments
 * passed through to a package.json script (`npm test -- …`) go to a tool nobody can name, so only the
 * path rule applies to them, plus no URL-shaped word (`http:host/x.ts`, `jsr:mod`; also for `bun test`)
 * other than a `file:line` filter (`a.test.ts:42`).
 */

/** A plain word or a relative path: no spaces, quotes, globs, `$` or `~`. */
const TASK_ARG = /^[\w.:=@+,/-]+$/u;
/**
 * The whole module as a package pattern: the one argument that may hold `..`. Exactly this word, as at
 * 474366b (review R1-1: `./pkg/...`, `x/...` or `...` asked there, so Auto may not run them now).
 */
const WHOLE_MODULE = "./...";
/** Where a value starts inside an argument (`--x=v`, `xml:v`, `a,v`). */
const VALUE_SPLIT = /[=:,]/u;
const isFlag = (word: string): boolean => word.startsWith("-");

/** A relative path that stays inside the project: no leading `/`, `~` or `-`, no `..` segment, nothing expanded. */
export function insideProjectPath(word: string): boolean {
  return /^[\w@%+=:,./-]+$/u.test(word) && !/^[/~-]/u.test(word) && !word.split("/").includes("..");
}

/**
 * A word shaped like a URL or a module specifier with a scheme (review C-BYP-8): its part before the
 * first `/` holds a `:` (`http:host/x.ts`, which WHATWG URL parsing reads as `http://host/x.ts`,
 * `jsr:mod`, `npm:pkg`, `github:o/r`). A runner that resolves specifiers could fetch and run it.
 * `src/a.ts:12` (a `:` after the first `/`) is not.
 */
export function looksLikeUrl(word: string): boolean {
  const slash = word.indexOf("/");
  return (slash < 0 ? word : word.slice(0, slash)).includes(":");
}

/**
 * A test runner's `file:line` filter with no folder (review F2: `a.test.ts:42`, which Auto ran at
 * 474366b): a name that starts with a letter, digit or `_` (never a flag), an extension, `:`, digits.
 * No scheme a runner fetches has a dot (`http:42`, `jsr:x`, `localhost:3000` are not this shape); a
 * dotted host with a port (`127.0.0.1:3000`) is, and was a task at 474366b too. Full also needs the
 * file to exist (full-grammar-tasks.ts).
 */
const LINE_FILTER = /^\w[\w.-]*\.[A-Za-z0-9]+:[0-9]{1,6}$/u;

export const isLineFilter = (word: string): boolean => LINE_FILTER.test(word);

/** A piece that names a place outside the project: absolute, home-relative, or climbing with `..`. */
function leavesProject(piece: string): boolean {
  return piece.startsWith("/") || piece.startsWith("~") || piece.split("/").includes("..");
}

/**
 * Whether an argument names a place outside the project or a URL: a piece after `=`, `:` or `,` that
 * leaves it, a short flag with a path glued on (`-B/tmp`, `-I~/x`, `-C..`), a `..` segment anywhere, `://`,
 * or a response file (`@/tmp/args`: gcc, javac, tsc and pytest read more arguments from it) outside it.
 */
export function argumentLeavesProject(arg: string): boolean {
  if (arg.includes("://") || /^-[A-Za-z]+([/~]|\.\.(\/|$))/u.test(arg) || /(^|[/=:,])\.\.(\/|$)/u.test(arg)) return true;
  if (arg.startsWith("@") && leavesProject(arg.slice(1))) return true;
  return arg.split(VALUE_SPLIT).some(leavesProject);
}

/**
 * An argument of a project task: a plain word or a relative path that stays below the project. A flag
 * holds no path at all (`--junitxml=/abs`, `-o/tmp/x`, `--outDir=../x` would write outside it), no `..`
 * appears anywhere but in the whole word `./...` (`-C..` glues it to a flag), and no argument is an `@file`
 * (pytest 8.2+ reads more arguments from it, past the flag lists).
 */
function isTaskArg(arg: string): boolean {
  if (!TASK_ARG.test(arg) || arg.startsWith("@")) return false;
  if (arg !== WHOLE_MODULE && arg.includes("..")) return false;
  if (isFlag(arg) && arg.includes("/")) return false;
  return !arg.split(VALUE_SPLIT).some(leavesProject);
}

/** A package.json script name (`build`, `test:unit`), never a file. */
const SCRIPT_NAME = /^[\w:-]+$/u;
const MAKE_FLAGS = new Set(["-k", "-s", "--keep-going", "--silent"]);
const MAKE_TARGET = /^[A-Za-z0-9_][\w.-]*$/u;
const CARGO_TASKS = new Set(["test", "build", "check", "clippy"]);
const GO_TASKS = new Set(["test", "build", "vet"]);
/** Flags that point a tool at another folder, config or program (`--manifest-path`, `go test -exec`, `pytest -p`). */
const TASK_FORBIDDEN_FLAG = /^-{1,2}(manifest-path|config|target-dir|Z|C|modfile|overlay|exec|toolexec|vettool|c|p|o|rootdir|confcutdir|override-ini)(=|$)/u;

/** The flags each tool may take in a task, by name (the part before `=`). Anything else asks. */
const PYTEST_FLAGS = new Set([
  "-q", "-v", "-x", "-s", "-l", "-k", "-m", "-n", "-W", "--quiet", "--verbose", "--exitfirst", "--lf", "--last-failed", "--ff",
  "--failed-first", "--nf", "--new-first", "--sw", "--stepwise", "--tb", "--maxfail", "--durations", "--no-header", "--co",
  "--collect-only", "--cov", "--cov-report", "--cov-branch", "--cov-fail-under", "--no-cov", "--strict-markers", "--disable-warnings",
  "--capture", "--showlocals", "--runxfail", "--doctest-modules", "--color", "--setup-show", "--dist", "--reruns", "--timeout",
  "--snapshot-update", "--asyncio-mode",
]);
/** Short clusters pytest reads as repeats or report letters (`-vv`, `-qq`, `-rA`, `-n4`). */
const PYTEST_CLUSTER = /^-(v+|q+|r[a-zA-Z]+|n\d+|x+)$/u;
/** go accepts one or two dashes for every flag. -ldflags/-gcflags are left out: -extld names a program. */
const GO_FLAGS = new Set([
  "run", "skip", "v", "count", "race", "cover", "covermode", "coverpkg", "coverprofile", "short", "timeout", "bench", "benchtime",
  "benchmem", "tags", "json", "failfast", "cpu", "parallel", "shuffle", "trimpath", "x", "n", "a", "fullpath", "buildvcs",
]);
const CARGO_FLAGS = new Set([
  "--release", "-r", "--workspace", "--all", "--all-targets", "--all-features", "--no-default-features", "--features", "-F",
  "--lib", "--bins", "--bin", "--tests", "--test", "--examples", "--example", "--benches", "--bench", "--doc", "--no-run",
  "--no-fail-fast", "-q", "--quiet", "-v", "-vv", "--verbose", "--locked", "--frozen", "--offline", "-j", "--jobs", "--package",
  "--exclude", "--color", "--message-format", "--timings", "--keep-going", "--profile", "--target",
]);
const BUN_TEST_FLAGS = new Set([
  "--watch", "--timeout", "--bail", "--rerun-each", "--only", "--todo", "--coverage", "-t", "--test-name-pattern", "--update-snapshots", "-u",
]);

const flagName = (arg: string): string => {
  const eq = arg.indexOf("=");
  return eq < 0 ? arg : arg.slice(0, eq);
};

/** Each flag is on the tool's list; flags after `--` (or go's `-args`) belong to the test binary and only the path rule applies. */
function flagsKnown(args: readonly string[], known: (name: string) => boolean, stopAt: ReadonlySet<string>): boolean {
  const stop = args.findIndex((arg) => stopAt.has(arg));
  const own = stop < 0 ? args : args.slice(0, stop);
  return own.every((arg) => !isFlag(arg) || known(flagName(arg)));
}

const pytestFlag = (name: string): boolean => PYTEST_FLAGS.has(name) || PYTEST_CLUSTER.test(name);
const goFlag = (name: string): boolean => GO_FLAGS.has(name.replace(/^--?/u, ""));
const DOUBLE_DASH = new Set(["--"]);
const GO_ARGS = new Set(["-args", "--args"]);

/** `npm test [-- args]` or `npm run <script> [-- args]`: no npm flags, so `--prefix ~` can't move it. */
function packageScriptTask(args: readonly string[]): boolean {
  const split = args.indexOf("--");
  const own = split < 0 ? args : args.slice(0, split);
  const passed = split < 0 ? [] : args.slice(split + 1);
  const [sub, script, ...rest] = own;
  const shape = (sub === "test" && script === undefined) || (sub === "run" && script !== undefined && SCRIPT_NAME.test(script) && rest.length === 0);
  return shape && passed.every((arg) => isTaskArg(arg) && (!looksLikeUrl(arg) || isLineFilter(arg)));
}

const toolArgsOk = (args: readonly string[]): boolean => args.every((arg) => isTaskArg(arg) && !TASK_FORBIDDEN_FLAG.test(arg));

/**
 * The short, curated list Auto mode runs without a prompt: the project's own tests and builds. The
 * command name must be written plainly (no path, no `VAR=` in front, no wrapper), and no argument may
 * leave the project or point the tool at another folder, config or program.
 */
export function isProjectTask(words: readonly string[]): boolean {
  const [first = "", ...args] = words;
  if (!/^[a-z0-9]+$/u.test(first)) return false;
  switch (first) {
    case "npm": case "pnpm": case "yarn":
      return packageScriptTask(args);
    case "bun":
      return packageScriptTask(args) || (args[0] === "test" && toolArgsOk(args.slice(1)) && !args.slice(1).some(looksLikeUrl) && flagsKnown(args.slice(1), (name) => BUN_TEST_FLAGS.has(name), DOUBLE_DASH));
    case "pytest":
      return toolArgsOk(args) && flagsKnown(args, pytestFlag, DOUBLE_DASH);
    case "python": case "python3":
      return args[0] === "-m" && args[1] === "pytest" && isProjectTask(["pytest", ...args.slice(2)]);
    case "make":
      return args.every((arg) => MAKE_FLAGS.has(arg) || /^-j\d*$/u.test(arg) || MAKE_TARGET.test(arg));
    case "cargo":
      return CARGO_TASKS.has(args[0] ?? "") && toolArgsOk(args.slice(1)) && flagsKnown(args.slice(1), (name) => CARGO_FLAGS.has(name), DOUBLE_DASH);
    case "go":
      return GO_TASKS.has(args[0] ?? "") && toolArgsOk(args.slice(1)) && flagsKnown(args.slice(1), goFlag, GO_ARGS);
    default:
      return false;
  }
}
