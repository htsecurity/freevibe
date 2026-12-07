/**
 * Interpreters and their eval flags, read the way the interpreters read them (audit 2026-12-07 §3.1,
 * §3.2). Versioned names are normalised to their family (`python3.12`, `pypy3` → python, `node22`,
 * `nodejs` → node, `perl5.36` → perl), and any single-dash argument holding one of the family's eval
 * letters counts (`-c'…'`, `-le'…'`, `-Ic`, `-pe`), wherever it sits: a script's own `-e` asks too.
 */
import { optionWidth, type OptionGrammar } from "./option-grammar.js";

export type InterpreterFamily =
  | "shell" | "python" | "node" | "bun" | "deno" | "perl" | "ruby" | "php" | "lua" | "r" | "osascript" | "tcl" | "julia" | "elixir" | "groovy" | "powershell";

const FAMILY_OF: Readonly<Record<string, InterpreterFamily>> = {
  sh: "shell", bash: "shell", zsh: "shell", dash: "shell", ksh: "shell", mksh: "shell", ash: "shell", yash: "shell", fish: "shell", csh: "shell", tcsh: "shell",
  python: "python", pypy: "python",
  node: "node", nodejs: "node", tsx: "node", "ts-node": "node",
  bun: "bun", deno: "deno", perl: "perl", ruby: "ruby", php: "php", lua: "lua", luajit: "lua",
  rscript: "r", r: "r", osascript: "osascript", tclsh: "tcl", wish: "tcl", julia: "julia", elixir: "elixir", groovy: "groovy",
  pwsh: "powershell", powershell: "powershell",
};

/** A name with a version glued on: `python3.12`, `node22`, `perl5.36`, `lua5.4`, `python3-dbg`. */
const VERSIONED = /^([a-z][a-z-]*?)-?v?\d+(\.\d+)*(-[a-z]+)?$/u;

/** The interpreter family of a command name (already lowercased basename), or undefined. */
export function interpreterFamily(name: string): InterpreterFamily | undefined {
  const exact = FAMILY_OF[name];
  if (exact !== undefined) return exact;
  const base = VERSIONED.exec(name)?.[1];
  return base === undefined ? undefined : FAMILY_OF[base];
}

/** Short eval letters per family: any single-dash argument holding one runs code from the command line. */
const EVAL_LETTERS: Readonly<Partial<Record<InterpreterFamily, string>>> = {
  python: "c", node: "ep", bun: "ep", perl: "eE", ruby: "e", php: "rRBE", lua: "e", r: "e", osascript: "e", julia: "eE", elixir: "e", groovy: "e",
};
/** Long eval options (`--eval`, `--eval=…`). */
const EVAL_LONG = new Set(["--eval", "--print", "--command", "--expr", "--init-command", "--encodedcommand"]);
/** Node options that load a module: a `data:` URL there is code on the command line. */
const NODE_LOADERS = new Set(["-r", "--require", "--import", "--loader", "--experimental-loader"]);

const longName = (arg: string): string => {
  const eq = arg.indexOf("=");
  return (eq < 0 ? arg : arg.slice(0, eq)).toLowerCase();
};

/** Whether any argument passes code to the interpreter on the command line. */
export function hasEvalArgument(family: InterpreterFamily, args: readonly string[]): boolean {
  const letters = EVAL_LETTERS[family] ?? "";
  return args.some((arg, i) => {
    if (arg.startsWith("--")) return EVAL_LONG.has(longName(arg)) || (family === "node" && isDataLoader(arg, args[i + 1]));
    if (!arg.startsWith("-") || arg.length < 2) return false;
    if (family === "node" && isDataLoader(arg, args[i + 1])) return true;
    return [...arg.slice(1)].some((letter) => letters.includes(letter));
  });
}

function isDataLoader(arg: string, next: string | undefined): boolean {
  const name = longName(arg);
  if (!NODE_LOADERS.has(name)) return false;
  const value = arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : next ?? "";
  return value.trim().toLowerCase().startsWith("data:");
}

/** Paths that read a file descriptor: code from stdin under another name. */
const FD_PATH = /^\/(dev\/(stdin|fd\/\d+)|proc\/[^/]+\/fd\/\d+)$/u;
export const isStdinPath = (arg: string): boolean => FD_PATH.test(arg);

/**
 * Each family's options as the interpreter reads them, so a value is never taken for the script
 * (`node --disable-warning X x.js`, `perl -I lib x.pl`, `bash -euo pipefail x.sh`). Eval letters and
 * options that read stdin or search PATH for the script (`python -i`, `perl -S`, `ruby -S`) are left
 * out: they are unknown, and Full asks. Families without a grammar skip every flag as one word.
 */
const GRAMMARS: Readonly<Partial<Record<InterpreterFamily, OptionGrammar>>> = {
  python: {
    plain: "BbdEIOPqRsSuvx", valued: "WXQ",
    longPlain: ["--version", "--help", "--help-env", "--help-xoptions", "--help-all"], longValued: ["--check-hash-based-pycs"],
  },
  node: {
    // node, plus ts-node and tsx (same family): ts-node -T/--transpile-only, -P/--project, tsx --tsconfig.
    plain: "cT", valued: "rCP", anyLongWithValue: true,
    longPlain: [
      "--test", "--test-only", "--watch", "--watch-preserve-output", "--check", "--no-warnings", "--enable-source-maps", "--trace-warnings",
      "--trace-deprecation", "--trace-uncaught", "--throw-deprecation", "--no-deprecation", "--pending-deprecation", "--expose-gc",
      "--experimental-strip-types", "--no-experimental-strip-types", "--experimental-transform-types", "--experimental-vm-modules",
      "--experimental-detect-module", "--experimental-require-module", "--experimental-test-coverage", "--preserve-symlinks",
      "--preserve-symlinks-main", "--abort-on-uncaught-exception", "--frozen-intrinsics", "--no-addons", "--inspect", "--inspect-brk",
      "--inspect-wait", "--cpu-prof", "--heap-prof", "--prof", "--version", "--help", "--transpile-only", "--esm", "--swc", "--files",
      "--pretty", "--no-cache",
    ],
    longValued: [
      "--require", "--import", "--loader", "--experimental-loader", "--conditions", "--input-type", "--title", "--env-file",
      "--env-file-if-exists", "--disable-warning", "--inspect-port", "--debug-port", "--watch-path", "--run", "--max-old-space-size",
      "--stack-size", "--test-reporter", "--test-reporter-destination", "--test-name-pattern", "--test-concurrency", "--test-timeout",
      "--experimental-default-type", "--unhandled-rejections", "--project", "--tsconfig", "--compiler",
    ],
  },
  ruby: {
    plain: "wdlnpacsvU", valued: "IrCE", attachedOnly: "WxTK0F",
    longPlain: ["--disable-gems", "--verbose", "--yjit", "--jit", "--version", "--help"],
    longValued: ["--encoding", "--external-encoding", "--internal-encoding", "--enable", "--disable"],
  },
  perl: { plain: "wWXTtcsnapU", valued: "I", attachedOnly: "MmlF0iCxdD" },
  php: { plain: "nqHlsweih", valued: "dczt" },
  lua: { plain: "vEW", valued: "l" },
  shell: {
    plain: "abefhklmnprtuvxBCEHPT", valued: "oO",
    longPlain: ["--norc", "--noprofile", "--posix", "--login", "--restricted", "--noediting", "--verbose", "--version", "--help"],
    longValued: ["--rcfile", "--init-file"],
  },
};

/** How many words an option takes in `family` (one when the family has no grammar), or undefined when unknown. */
function familyOptionWidth(family: InterpreterFamily, arg: string): 1 | 2 | undefined {
  const grammar = GRAMMARS[family];
  if (grammar === undefined) return 1;
  return optionWidth(grammar, arg.startsWith("+") && family === "shell" ? `-${arg.slice(1)}` : arg);
}

/** Ways to run code that is neither a script operand nor stdin: a module, node's test runner, a package script. */
const MODULE_FLAGS = new Set(["-m", "--test", "--run"]);
const INFO_FLAGS = new Set(["--version", "--help", "-version", "-help"]);
/** Short version/help flags, only where they mean that (`sh -v` is verbose and reads stdin). */
const SHORT_INFO_FLAGS: Readonly<Partial<Record<InterpreterFamily, ReadonlySet<string>>>> = {
  node: new Set(["-v", "-h"]), bun: new Set(["-v", "-h"]), python: new Set(["-V", "-h"]), ruby: new Set(["-v", "-h"]), perl: new Set(["-v", "-V"]),
};

/** Only a version or help check: no code runs. */
export function isInfoOnly(family: InterpreterFamily, args: readonly string[]): boolean {
  const short = SHORT_INFO_FLAGS[family];
  return args.length > 0 && args.every((arg) => INFO_FLAGS.has(arg) || short?.has(arg) === true);
}

/** Index of the script operand: the first word that is not a flag or a flag's value, or -1. */
export function scriptOperandIndex(family: InterpreterFamily, args: readonly string[]): number {
  let i = 0;
  while (i < args.length) {
    const arg = args[i] ?? "";
    if (arg === "--") return i + 1 < args.length ? i + 1 : -1;
    if (arg === "-" || !arg.startsWith("-") && !arg.startsWith("+")) return i;
    i += familyOptionWidth(family, arg) ?? 1;
  }
  return -1;
}

/** An option before the script (or in `args`, when there is none) that the family's grammar does not know. */
export function hasUnknownOption(family: InterpreterFamily, args: readonly string[]): boolean {
  let i = 0;
  while (i < args.length) {
    const arg = args[i] ?? "";
    if (arg === "--" || arg === "-" || !arg.startsWith("-") && !arg.startsWith("+")) return false;
    const width = familyOptionWidth(family, arg);
    if (width === undefined) return true;
    i += width;
  }
  return false;
}

/** The script operand, or undefined. */
export function scriptOperand(family: InterpreterFamily, args: readonly string[]): string | undefined {
  const at = scriptOperandIndex(family, args);
  return at < 0 ? undefined : args[at];
}

/**
 * Whether the interpreter reads its code from stdin or a file descriptor: `-` or `/dev/stdin` as the
 * script, a shell's `-s`, or no script at all (no eval flag, module, or version/help check).
 */
export function readsCodeFromStdin(family: InterpreterFamily, args: readonly string[]): boolean {
  if (args.some(isStdinPath)) return true;
  if (family === "shell" && args.some((arg) => /^-[A-Za-z]*s[A-Za-z]*$/u.test(arg))) return true;
  if (isInfoOnly(family, args)) return false;
  if (hasEvalArgument(family, args) || args.some((arg) => MODULE_FLAGS.has(longName(arg)))) return false;
  const script = scriptOperand(family, args);
  return script === undefined || script === "-";
}
