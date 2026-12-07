/**
 * The tool table of Full mode's closed grammar (full-grammar.ts): every command name Full may run
 * unasked, with its exact flag spellings and what its operands are. A name, flag or flag value not
 * written here asks. No prefixes, no `--opt=value`, no short clusters unless the cluster is listed,
 * and a flag's value is always the next word (`-n 5`, never `-n5`). Each entry is justified in
 * docs/decisions.md (2026-12-07, slice C rebuild).
 */

/**
 * What a flag takes: nothing, a count, free text (a pattern, a message), a project path, one of a few
 * words, or a word of a fixed character set (quoted or not, never starting with `-`).
 */
export type FlagValue = "none" | "number" | "text" | "path" | readonly string[] | RegExp;

/**
 * What the words that are not flags are: project paths, free text (echo, tr), a text pattern and then
 * paths (grep, rg), git revisions or paths (same rules as paths), or nothing.
 */
export type OperandKind = "paths" | "texts" | "pattern-paths" | "refs" | "none";

export interface ToolSpec {
  readonly flags: Readonly<Record<string, FlagValue>>;
  readonly operands: OperandKind;
  readonly minOperands?: number;
  readonly maxOperands?: number;
  /** Its path operands are written, moved or deleted: they may not name an autorun location. */
  readonly writes?: true;
  /**
   * The last operand is a copy or move destination (chain rule). Every source is an existing regular
   * file (lstat: no folder, no link); the destination is new, a regular file, or a folder whose
   * `dest/name` is new or a regular file.
   */
  readonly destination?: true;
  /** May stand after a `|` (reads a pipe and only prints). */
  readonly filter?: true;
  /** Also takes `-N` (1 to 9999) as a count: `head -5`, `git log -3`. */
  readonly count?: true;
  /** For pattern-paths: these flags mean there is no pattern operand (`grep -e x`, `rg --files`). */
  readonly patternFlags?: readonly string[];
  /** At least one of these flags must be given (`git commit -m`, `git restore --staged`, `tsc --noEmit`). */
  readonly requires?: readonly string[];
  /** Expands glob patterns in its own operands (eslint, prettier): a quoted operand asks, since `'.vsc*'` names no autorun place as written. */
  readonly globs?: true;
  /** An unquoted `--` ends the flags and every later word is a path (`git diff -- src`); at least one must follow. */
  readonly pathsAfterDashDash?: true;
  /**
   * Reads its flags anywhere among the operands (find's predicates follow its paths; git's own option
   * parser permutes). Every other tool takes flags only before the first operand (review R3-1,
   * recheck C-R1-1): macOS getopt stops there, so in `uniq a -c` the `-c` is the output file and in
   * `cut -c 1 a.txt -d /abs` the `-d` and `/abs` are files to read; with POSIXLY_CORRECT in the user's
   * environment, getopt_long tools (sort) stop there too.
   */
  readonly flagsAnywhere?: true;
  /** Every operand must be an existing regular file by lstat (diff: a folder operand compares the files in it, following links; recheck C-R1-2). */
  readonly regularFiles?: true;
  /** With any of these flags the tool rewrites its operands in place: at least one, each an existing regular file. */
  readonly inPlace?: readonly string[];
}

const flags = (none: readonly string[], valued: Readonly<Record<string, FlagValue>> = {}): Readonly<Record<string, FlagValue>> => ({
  ...Object.fromEntries(none.map((flag) => [flag, "none" as const])),
  ...valued,
});

/** The -E and -w clusters agents type (review F3), spelled exactly; `-R` stays out (GNU grep follows every link with it). */
const GREP_CLUSTERS = ["-rE", "-nE", "-iE", "-rnE", "-rniE", "-rnw", "-rniw"];
const GREP_FLAGS = flags(
  ["-n", "-i", "-r", "-l", "-c", "-v", "-w", "-E", "-F", "-o", "-h", "-H", "-s", "-q", "-rn", "-ri", "-rl", "-in", "-il", "-ni", "-rni", "-rin", ...GREP_CLUSTERS],
  { "-e": "text", "-A": "number", "-B": "number", "-C": "number" },
);
const RG_FLAGS = flags(
  ["-n", "-i", "-l", "-c", "-w", "-F", "-S", "-v", "--files", "--hidden", "--no-ignore"],
  { "-e": "text", "-t": /^[A-Za-z]{1,20}$/u, "-A": "number", "-B": "number", "-C": "number" },
);
/** find -name/-iname patterns: `*` is the only glob character (quoted, since the scanner rejects it bare). */
const FIND_NAME = /^[A-Za-z0-9_.*][A-Za-z0-9_.*-]*$/u;
/** find -path: a plain project path, no glob character at all. */
const FIND_PATH = /^[A-Za-z0-9_./][A-Za-z0-9_./-]*$/u;
const HEAD_FLAGS = flags([], { "-n": "number", "-c": "number" });

/** Read-only file and text tools, and the file changes inside the project. */
export const FILE_TOOLS: Readonly<Record<string, ToolSpec>> = {
  ls: { flags: flags(["-l", "-a", "-la", "-al", "-lh", "-lah", "-alh", "-A", "-1", "-R", "-t", "-lt", "-ltr", "-S", "-d", "-F", "-h"]), operands: "paths" },
  cat: { flags: flags(["-n"]), operands: "paths", filter: true },
  head: { flags: HEAD_FLAGS, operands: "paths", filter: true, count: true },
  tail: { flags: HEAD_FLAGS, operands: "paths", filter: true, count: true },
  wc: { flags: flags(["-l", "-w", "-c", "-m"]), operands: "paths", filter: true },
  file: { flags: flags(["-b"]), operands: "paths", minOperands: 1 },
  stat: { flags: {}, operands: "paths", minOperands: 1 },
  du: { flags: flags(["-s", "-h", "-sh"]), operands: "paths" },
  pwd: { flags: {}, operands: "none" },
  echo: { flags: flags(["-n"]), operands: "texts" },
  // No -r: a recursive diff follows a link inside either folder and prints a file outside (recheck C-R1-2).
  diff: { flags: flags(["-u", "-q"]), operands: "paths", minOperands: 2, maxOperands: 2, regularFiles: true },
  grep: { flags: GREP_FLAGS, operands: "pattern-paths", filter: true, patternFlags: ["-e"] },
  rg: { flags: RG_FLAGS, operands: "pattern-paths", filter: true, patternFlags: ["-e", "--files"] },
  find: {
    flags: flags(["-print"], { "-name": FIND_NAME, "-iname": FIND_NAME, "-path": FIND_PATH, "-type": ["f", "d", "l"], "-maxdepth": "number", "-mindepth": "number" }),
    operands: "paths",
    flagsAnywhere: true,
  },
  tree: { flags: flags(["-a", "-d", "-f"], { "-L": "number", "-I": "text" }), operands: "paths" },
  sort: { flags: flags(["-n", "-r", "-u", "-nr", "-rn", "-f"], { "-k": "text", "-t": "text" }), operands: "paths", filter: true },
  uniq: { flags: flags(["-c", "-d", "-u"]), operands: "paths", maxOperands: 1, filter: true },
  cut: { flags: flags([], { "-d": "text", "-f": "text", "-c": "text" }), operands: "paths", filter: true },
  tr: { flags: flags(["-d", "-s"]), operands: "texts", minOperands: 1, maxOperands: 2, filter: true },
  mkdir: { flags: flags(["-p"]), operands: "paths", minOperands: 1, writes: true },
  touch: { flags: {}, operands: "paths", minOperands: 1, writes: true },
  // No flags: `-r`/`-R` copy a tree, which may hold links into the landing folder (C rebuild, ~13:50).
  cp: { flags: {}, operands: "paths", minOperands: 2, writes: true, destination: true },
  mv: { flags: {}, operands: "paths", minOperands: 2, writes: true, destination: true },
  rm: { flags: {}, operands: "paths", minOperands: 1, writes: true },
};

/**
 * The TypeScript compiler (type check only: without --noEmit it writes wherever tsconfig's outDir
 * points, outside the project too; review C-BYP-4), ESLint and Prettier, with no flag that loads a
 * config, plugin or formatter from elsewhere.
 */
export const DEV_TOOLS: Readonly<Record<string, ToolSpec>> = {
  tsc: { flags: flags(["--noEmit"], { "-p": "path", "--project": "path" }), operands: "none", requires: ["--noEmit"] },
  eslint: { flags: flags(["--fix", "--quiet"]), operands: "paths", writes: true, globs: true, inPlace: ["--fix"] },
  prettier: { flags: flags(["--check", "--write", "-c", "-w", "-l", "--list-different"]), operands: "paths", writes: true, globs: true, inPlace: ["--write", "-w"] },
};

/**
 * git subcommands: reads, staging, a commit with a message, and unstaging. No global option is
 * accepted, and none runs unasked unless the project holds its repository's own `.git` (full-grammar.ts).
 */
export const GIT_SUBCOMMANDS: Readonly<Record<string, ToolSpec>> = {
  status: { flags: flags(["-s", "--short", "-b", "-sb", "--porcelain"]), operands: "paths", flagsAnywhere: true },
  diff: { flags: flags(["--stat", "--cached", "--staged", "--name-only", "--name-status", "--shortstat"]), operands: "refs", pathsAfterDashDash: true, flagsAnywhere: true },
  log: { flags: flags(["--oneline", "--stat", "--graph", "--decorate", "--all", "-p"], { "-n": "number" }), operands: "refs", count: true, pathsAfterDashDash: true, flagsAnywhere: true },
  show: { flags: flags(["--stat", "--name-only", "--name-status"]), operands: "refs", flagsAnywhere: true },
  branch: { flags: flags(["-a", "-v", "--list", "--show-current"]), operands: "none", flagsAnywhere: true },
  "rev-parse": { flags: flags(["--show-toplevel", "--abbrev-ref", "--short", "--git-dir"]), operands: "refs", flagsAnywhere: true },
  "ls-files": { flags: flags(["-c", "-m", "-o", "-d", "--cached", "--modified", "--others", "--deleted", "--exclude-standard"]), operands: "paths", flagsAnywhere: true },
  blame: { flags: {}, operands: "paths", minOperands: 1, maxOperands: 1, flagsAnywhere: true },
  add: { flags: flags(["-A", "--all", "-u"]), operands: "paths", flagsAnywhere: true },
  commit: { flags: flags(["-a"], { "-m": "text", "-am": "text" }), operands: "none", requires: ["-m", "-am"], flagsAnywhere: true },
  restore: { flags: flags(["--staged"]), operands: "paths", minOperands: 1, requires: ["--staged"], flagsAnywhere: true },
};
