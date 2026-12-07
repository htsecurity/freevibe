/**
 * Tools that run code or a program named in an argument (audit 2026-12-07 "not on the list"): awk's
 * system() and pipes, sed's `e`, tar's checkpoint and compress programs, make --eval, rg --pre, fd -x,
 * rsync -e, git rebase --exec, cargo --config, go -toolexec, npm --script-shell… Such a command is
 * marked hidden: Full asks and it is never granted. Every check is one pass over the arguments.
 */
import { DEV_TOOLS } from "./dev-tools.js";
import { isStdinPath } from "./interpreters.js";
import { argumentLeavesProject, insideProjectPath } from "./task-args.js";

const isFlag = (word: string): boolean => word.startsWith("-");
const longName = (arg: string): string => {
  const eq = arg.indexOf("=");
  return (eq < 0 ? arg : arg.slice(0, eq)).toLowerCase();
};
/** A single-dash argument holding one of `letters` (`-xI`, `-avze`). */
const shortHas = (arg: string, letters: string): boolean =>
  arg.startsWith("-") && !arg.startsWith("--") && [...arg.slice(1)].some((letter) => letters.includes(letter));

/**
 * GNU long options also accept an unambiguous prefix (`--checkpoint-a`, `--to-c`, `--ev`), so a
 * dangerous option matches any of its prefixes from `minimum` characters on.
 */
function longPrefixOf(arg: string, options: readonly string[], minimum: number): boolean {
  if (!arg.startsWith("--")) return false;
  const name = longName(arg).slice(2);
  return name.length >= minimum && options.some((option) => option.startsWith(name));
}

/* ───────────────────────── program files (-f) ───────────────────────── */

/** How a tool names a file holding its program (`sed -f`, `awk -f`/`-E`/gawk `-i`, `make -f`). */
interface ProgramFileOptions {
  /** Short options whose value is a program file. */
  readonly letters: string;
  /** Other short options with a value: the rest of the cluster or the next word is not a flag. */
  readonly valued: string;
  /** Long options naming a program file (any GNU prefix from two letters: `--fi=-`). */
  readonly longs: readonly string[];
}

const SED_FILES: ProgramFileOptions = { letters: "f", valued: "el", longs: ["file"] };
const AWK_FILES: ProgramFileOptions = { letters: "fEi", valued: "Fvel", longs: ["file", "exec", "include"] };
const MAKE_FILES: ProgramFileOptions = { letters: "f", valued: "CIoW", longs: ["file", "makefile"] };

/** The value of the first short option in a cluster that takes one (`-nf -`, `-f-`, `-kf x`). */
function clusterValue(args: readonly string[], i: number, options: ProgramFileOptions): { readonly letter: string; readonly value: string; readonly next: number } | undefined {
  const arg = args[i] ?? "";
  const at = [...arg.slice(1)].findIndex((letter) => options.letters.includes(letter) || options.valued.includes(letter));
  if (at < 0) return undefined;
  const attached = arg.slice(at + 2);
  return attached === "" ? { letter: arg.charAt(at + 1), value: args[i + 1] ?? "", next: i + 1 } : { letter: arg.charAt(at + 1), value: attached, next: i };
}

/** Every program file named on the command line, in getopt's reading of clusters and long options. */
function programFiles(args: readonly string[], options: ProgramFileOptions): readonly string[] {
  const files: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? "";
    if (arg === "--") break;
    if (arg.startsWith("--")) {
      if (!longPrefixOf(arg, options.longs, 2)) continue;
      files.push(arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : args[(i += 1)] ?? "");
    } else if (arg.startsWith("-") && arg.length > 1) {
      const found = clusterValue(args, i, options);
      if (found === undefined) continue;
      if (options.letters.includes(found.letter)) files.push(found.value);
      i = found.next;
    }
  }
  return files;
}

/** A program read from stdin or a file descriptor (`-f -`, `/dev/stdin`) or from outside the project. */
const hiddenProgramFile = (args: readonly string[], options: ProgramFileOptions): boolean =>
  programFiles(args, options).some((file) => file === "-" || isStdinPath(file) || !insideProjectPath(file));

/* ───────────────────────── sed ───────────────────────── */

/** Index after a delimited part (`/re/`), escapes skipped; -1 when it is not closed. */
function skipDelimited(script: string, from: number, delimiter: string): number {
  let i = from;
  while (i < script.length) {
    const char = script.charAt(i);
    if (char === "\\") i += 2;
    else if (char === delimiter) return i + 1;
    else i += 1;
  }
  return -1;
}

const skipTo = (script: string, from: number, stops: string): number => {
  let i = from;
  while (i < script.length && !stops.includes(script.charAt(i))) i += 1;
  return i;
};

/** Index after the address (`1`, `$`, `/re/I`, `\cREc`, `1,5`, `0~2`, `!`), or -1 when it is not closed. */
function skipAddress(script: string, from: number): number {
  let i = from;
  for (let part = 0; part < 2; part += 1) {
    const char = script.charAt(i);
    if (/[\d$+~]/u.test(char)) {
      while (i < script.length && /[\d$+~]/u.test(script.charAt(i))) i += 1;
    } else if (char === "/" || char === "\\") {
      const delimiter = char === "/" ? "/" : script.charAt(i + 1);
      i = skipDelimited(script, char === "/" ? i + 1 : i + 2, delimiter);
      if (i < 0) return -1;
      while (script.charAt(i) === "I" || script.charAt(i) === "M") i += 1;
    }
    if (script.charAt(i) !== ",") break;
    i += 1;
  }
  while (script.charAt(i) === " " || script.charAt(i) === "!") i += 1;
  return i;
}

/** `s` / `y`: the delimited parts, then (for `s`) the flags. Returns the index after, or -1 for code. */
function skipSubstitution(script: string, from: number, command: string): number {
  const delimiter = script.charAt(from);
  if (delimiter === "" || delimiter === "\n" || delimiter === "\\") return -1;
  const afterPattern = skipDelimited(script, from + 1, delimiter);
  const afterReplacement = afterPattern < 0 ? -1 : skipDelimited(script, afterPattern, delimiter);
  if (afterReplacement < 0 || command === "y") return afterReplacement;
  let i = afterReplacement;
  while (/[gpiImMe0-9w]/u.test(script.charAt(i)) && i < script.length) {
    const flag = script.charAt(i);
    if (flag === "e") return -1;
    if (flag === "w") return skipTo(script, i, "\n");
    i += 1;
  }
  return i;
}

/** Index after a text argument (`a\`, `i text`): to the end of the line, and on while a line ends in a backslash. */
function skipText(script: string, from: number): number {
  let i = skipTo(script, from, "\n");
  while (i < script.length && script.charAt(i - 1) === "\\") i = skipTo(script, i + 1, "\n");
  return i;
}

const SED_PLAIN = new Set([..."=dDgGhHnNpPxzFlLqQ{}"]);
const SED_TEXT = new Set([..."aic"]);
const SED_REST_OF_LINE = new Set([..."rRwW#"]);
const SED_LABEL = new Set([..."btTv:"]);

/** Whether a sed script runs a command (`e`, `s///e`). Anything it can't read counts as code. */
export function sedRunsCode(script: string): boolean {
  let i = 0;
  while (i < script.length) {
    while (" \t\n;".includes(script.charAt(i)) && i < script.length) i += 1;
    if (i >= script.length) return false;
    i = skipAddress(script, i);
    if (i < 0) return true;
    const command = script.charAt(i);
    if (command === "e") return true;
    if (command === "s" || command === "y") i = skipSubstitution(script, i + 1, command);
    else if (SED_TEXT.has(command)) i = skipText(script, i + 1);
    else if (SED_REST_OF_LINE.has(command)) i = skipTo(script, i + 1, "\n");
    else if (SED_LABEL.has(command)) i = skipTo(script, i + 1, ";\n");
    else if (SED_PLAIN.has(command)) i = /[qQlL]/u.test(command) ? skipTo(script, i + 1, ";\n}") : i + 1;
    else return true;
    if (i < 0) return true;
  }
  return false;
}

/** The sed scripts of a command line: `-e`/`--expression` values, else the first operand (BSD `-i ''` skipped). */
function sedScripts(args: readonly string[]): readonly string[] {
  const scripts: string[] = [];
  const operands: string[] = [];
  let bsdSuffix = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? "";
    if (arg === "-e" || arg === "--expression") scripts.push(args[(i += 1)] ?? "");
    else if (arg.startsWith("--expression=")) scripts.push(arg.slice("--expression=".length));
    else if (/^-[nrEsuz]*e$/u.test(arg)) scripts.push(args[(i += 1)] ?? "");
    else if (/^-[nrEsuz]*e./u.test(arg)) scripts.push(arg.slice(arg.indexOf("e") + 1));
    else if (arg === "-f" || arg === "--file") i += 1;
    else if (arg === "-i") bsdSuffix = true;
    else if (!isFlag(arg)) operands.push(arg);
  }
  if (scripts.length > 0 || programFiles(args, SED_FILES).length > 0) return scripts;
  const [first, second] = operands;
  const suffixFirst = bsdSuffix && second !== undefined && first !== undefined && /^[.\w-]*$/u.test(first);
  const script = suffixFirst ? second : first;
  return script === undefined ? [] : [script];
}

/* ───────────────────────── awk ───────────────────────── */

/** Characters after which awk expects an operand, so a `/` there opens a regex, never a division. */
const AWK_OPERAND_EXPECTED = new Set(["", "(", ",", "!", "~", "{", "}", ";", "&", "|", "\n"]);

const WORD_CHAR = /\w/u;

/** `system` followed by `(` at `i`, as a word of its own. */
function callsSystem(program: string, i: number): boolean {
  if (!program.startsWith("system", i) || WORD_CHAR.test(program.charAt(i - 1))) return false;
  let after = i + "system".length;
  while (program.charAt(after) === " " || program.charAt(after) === "\t") after += 1;
  return program.charAt(after) === "(";
}

/**
 * An awk program that runs a command: system(), a pipe (`print | "sh"`, `"cmd" | getline`, `|&`), @load,
 * or any other gawk `@` construct (`@include "file"`, an indirect call `@f("id")` to a builtin).
 * String and regex literals are skipped (`"a|b"`, `/a|b/` hold no pipe); one that is not closed counts.
 */
export function awkRunsCode(program: string): boolean {
  if (program.includes("@load")) return true;
  let last = "";
  let i = 0;
  while (i < program.length) {
    const char = program.charAt(i);
    if (char === '"' || (char === "/" && AWK_OPERAND_EXPECTED.has(last))) {
      i = skipDelimited(program, i + 1, char);
      if (i < 0) return true;
      last = char;
      continue;
    }
    if (char === "|" && program.charAt(i + 1) === "|") {
      last = "|";
      i += 2;
      continue;
    }
    if (char === "|" || char === "@" || (char === "s" && callsSystem(program, i))) return true;
    if (char !== " " && char !== "\t") last = char;
    i += 1;
  }
  return false;
}

/** awk's program text and `-e`/`--source` texts; `-F` and `-v` values are data. `-l`/`--load` loads a library. */
function awkFacts(args: readonly string[]): boolean {
  if (hiddenProgramFile(args, AWK_FILES)) return true;
  let programSeen = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? "";
    if (arg === "-l" || arg.startsWith("--load") || /^-l./u.test(arg)) return true;
    if (arg === "-F" || arg === "-v" || arg === "-i" || arg === "--assign" || arg === "--field-separator" || arg === "--include") i += 1;
    else if (arg === "-f" || arg === "--file" || arg === "-E" || arg === "--exec") { programSeen = true; i += 1; }
    else if (arg === "-e" || arg === "--source") { programSeen = true; if (awkRunsCode(args[(i += 1)] ?? "")) return true; }
    else if (isFlag(arg)) continue;
    else if (!programSeen) { programSeen = true; if (awkRunsCode(arg)) return true; }
  }
  return false;
}

/* ───────────────────────── per tool ───────────────────────── */

const TAR_PROGRAM_OPTIONS = ["checkpoint-action", "to-command", "use-compress-program", "info-script", "new-volume-script", "rsh-command", "rmt-command"];

function tarFacts(args: readonly string[]): boolean {
  const [first = ""] = args;
  if (!isFlag(first) && /^[A-Za-z]+$/u.test(first) && /[IF]/u.test(first)) return true;
  return args.some((arg) => longPrefixOf(arg, TAR_PROGRAM_OPTIONS, 3) || shortHas(arg, "IF"));
}

const makeFacts = (args: readonly string[]): boolean =>
  hiddenProgramFile(args, MAKE_FILES) || args.some((arg) => longPrefixOf(arg, ["eval"], 2) || shortHas(arg, "E"));

/** git's global flags whose value is the next word. */
export const GIT_VALUE_FLAGS: ReadonlySet<string> = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--attr-source"]);

/** Where git's subcommand is: after its global flags (`-C dir`, `-c key=value`, `--git-dir dir` … take a value). */
export function gitSubcommandIndex(args: readonly string[]): number {
  let i = 0;
  while (i < args.length && isFlag(args[i] ?? "")) i += GIT_VALUE_FLAGS.has(args[i] ?? "") ? 2 : 1;
  return i;
}

function gitFacts(args: readonly string[]): boolean {
  const at = gitSubcommandIndex(args);
  const sub = args[at]?.toLowerCase();
  const rest = args.slice(at + 1);
  if (sub === "rebase") return rest.some((arg) => longPrefixOf(arg, ["exec"], 2) || shortHas(arg, "x"));
  if (sub === "bisect") return rest[0]?.toLowerCase() === "run";
  if (sub === "grep") return rest.some((arg) => longPrefixOf(arg, ["open-files-in-pager"], 2) || /^-O/u.test(arg));
  return args.slice(0, at).some((arg) => longPrefixOf(arg, ["exec-path"], 6) && arg.includes("="));
}

const GO_PROGRAM_FLAGS = new Set(["exec", "toolexec", "vettool"]);
const goFacts = (args: readonly string[]): boolean =>
  args.some((arg) => isFlag(arg) && (GO_PROGRAM_FLAGS.has(longName(arg).replace(/^--?/u, "")) || (/^--?ldflags/u.test(arg) && arg.includes("extld"))));

/** `gcc -wrapper prog,args` runs every subprogram through `prog`. */
const compilerFacts = (args: readonly string[]): boolean => args.some((arg) => arg === "-wrapper");

/** npm/pnpm/yarn options that pick the shell or node options a script runs with, and `exec -c`. */
const PM_PROGRAM_OPTIONS = new Set(["--script-shell", "--node-options", "--shell", "--call", "-c"]);
/** The package manager's own options: those before `--` (the rest go to the script). */
function pmFacts(args: readonly string[]): boolean {
  const split = args.indexOf("--");
  return (split < 0 ? args : args.slice(0, split)).some((arg) => PM_PROGRAM_OPTIONS.has(longName(arg)));
}

/** java options that run a command (`-XX:OnError=…`, `-XX:OnOutOfMemoryError=…`) or load an agent. */
const javaFacts = (args: readonly string[]): boolean =>
  args.some((arg) => /^-XX:On/iu.test(arg) || /^-(javaagent|agentpath|agentlib)(:|$)/u.test(arg));

/** rustc's codegen options naming the linker or its arguments (`-C linker=…`, `-Clinker=…`, `--codegen=…`). */
function rustcFacts(args: readonly string[]): boolean {
  return args.some((arg, i) => {
    const value = arg === "-C" || arg === "--codegen" ? args[i + 1] ?? "" : arg.startsWith("-C") ? arg.slice(2) : arg.startsWith("--codegen=") ? arg.slice("--codegen=".length) : undefined;
    return value !== undefined && /^link(er|-args?)/u.test(value);
  });
}

/** fd's short options that take a value; `x`/`X` (exec) anywhere before one of them runs a command (`-Hxid`). */
const FD_VALUED = "dteESjco";
function fdFacts(args: readonly string[]): boolean {
  return args.some((arg) => {
    if (["--exec", "--exec-batch"].includes(longName(arg))) return true;
    if (!arg.startsWith("-") || arg.startsWith("--")) return false;
    for (const letter of arg.slice(1)) {
      if (letter === "x" || letter === "X") return true;
      if (FD_VALUED.includes(letter)) return false;
    }
    return false;
  });
}

/**
 * A dev tool's `data:` module (`mocha -r data:…`, `--plugin=data:…`) or a response file outside the
 * project (`@/tmp/args`, `@../x`); a tag or scope (`@slow suite`, `@smoke|@fast`, `@scope/pkg`) is no path.
 */
const devToolFacts = (args: readonly string[]): boolean =>
  args.some((arg) => /data:/iu.test(arg) || (arg.startsWith("@") && argumentLeavesProject(arg.slice(1))));

const CHECKS: Readonly<Record<string, (args: readonly string[]) => boolean>> = {
  sed: (args) => hiddenProgramFile(args, SED_FILES) || sedScripts(args).some(sedRunsCode),
  gsed: (args) => hiddenProgramFile(args, SED_FILES) || sedScripts(args).some(sedRunsCode),
  awk: awkFacts, gawk: awkFacts, mawk: awkFacts, nawk: awkFacts,
  tar: tarFacts, gtar: tarFacts, bsdtar: tarFacts,
  make: makeFacts, gmake: makeFacts,
  rg: (args) => args.some((arg) => longName(arg) === "--pre"),
  fd: fdFacts,
  sort: (args) => args.some((arg) => longPrefixOf(arg, ["compress-program"], 2)),
  zip: (args) => args.some((arg) => /^-[^-]*TT/u.test(arg) || longPrefixOf(arg, ["unzip-command"], 3)),
  java: javaFacts,
  rustc: rustcFacts,
  rsync: (args) => args.some((arg) => longPrefixOf(arg, ["rsh", "rsync-path"], 3) || shortHas(arg, "e")),
  git: gitFacts,
  cargo: (args) => args.some((arg) => longName(arg) === "--config"),
  go: goFacts,
  npm: pmFacts, pnpm: pmFacts, yarn: pmFacts, npx: pmFacts, bunx: pmFacts,
  pylint: (args) => args.some((arg) => longPrefixOf(arg, ["init-hook"], 4)),
  tsup: (args) => args.some((arg) => ["--onsuccess", "--on-success"].includes(longName(arg))),
  mypy: (args) => args.some((arg) => longPrefixOf(arg, ["python-executable"], 4)),
  ...Object.fromEntries(["gcc", "g++", "cc", "c++", "clang", "clang++"].map((name) => [name, compilerFacts])),
};

/** Whether this tool's arguments are read for code here, so an argument bash rewrites (`$X`, `{a,b}`) can't be trusted. */
export const inspectsArguments = (name: string): boolean => CHECKS[name] !== undefined;

/** Whether the tool runs code or a program written in one of its arguments. */
export function runsCodeFromArgument(name: string, args: readonly string[]): boolean {
  return CHECKS[name]?.(args) === true || (DEV_TOOLS.has(name) && devToolFacts(args));
}
