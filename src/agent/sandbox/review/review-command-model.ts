/**
 * What a shell command may run, for the hook table (flags-hooks.ts, S9 sec round 4, R1-01/04/08). Pure.
 * Fail closed by construction: no list of programs decides what counts. Every word of every simple
 * command may name a path (`node x`, `zx x`, `x`, `. x`), and so may the value after `=` in an option
 * (`--require=./x`, `NODE_OPTIONS=--require=./x`), an attached short option (`-r./x`), every word of a
 * word with blanks (`sh -c 'node x'`, `NODE_OPTIONS="--require ./x"`) and every quoted string inside a
 * word (`-e "require('./x')"`). Every word may also name a package script (`npm run x`, `run-s x`,
 * `"npm:x"`, script-name lists), and a glob word names every path and script it matches.
 * `cd <dir>` (or `pushd`) adds `<dir>` to the folders the later commands run from (the old ones stay).
 * A folder option (`pnpm -C tools exec node x`, `yarn --cwd tools`, `env -C tools`) is read without
 * knowing which options take folders: every piece of a command is also read below every other piece.
 * A `PATH=` value of literal folders (and `$PATH` itself) puts those folders first: every file below them
 * may run by its bare name, so each is a glob; direnv's `PATH_add <dir>` too.
 * Unmodelled: a word with an expansion (review-shell-words.ts), unless it is a lone positional parameter
 * (git supplies it) or an argument of a program that runs nothing (`[`, `test`, `echo`, `printf`, `exit`,
 * …) in a text or script with no sink (review-shell-words.ts: no pipe, process substitution or file
 * redirection anywhere, `exec > f` on another line included); a variable set by `read`, `mapfile`,
 * `getopts` or `for` is tainted like one assigned an expansion, and setting `PATH` that way is unmodelled; a command-prefix assignment with one (`NODE_OPTIONS=$X node`);
 * `export` of a value with one, or of a variable assigned one; `set -a` after one; lint-staged given its
 * own config or folder (`-c`, `--config`, `--cwd`, however spelled); a `cd` whose folder is not literal;
 * a command with more than MAX_PIECES pieces (too many to read below each other).
 * Round 5 (S9R2): a word starting with `!` (git's command values) is also read without it; a dotted word
 * and `from a import b` name Python modules (flags-hook-targets.ts). Unmodelled too: a word with blanks
 * nested past MAX_DEPTH; a command that reads another command's output (review-shell-words.ts `fed`)
 * unless it only filters text (`grep`, `head`, `sort`…) or the text's only producers are literal `echo` /
 * `printf` and every fed command is a bare program (`echo "node x.js" | sh`); `xargs` and `parallel`, `find -exec` / `-ok`,
 * `fd -x` / `-X`, and a `{}` word (what runs is the run-time output of a search); a bare `cd` (home) and a
 * `~` folder in `PATH`; inline code (a word with `(`) that joins several string pieces, concatenates one
 * (`'./a' + b`) or interpolates a template literal (`${…}`). Quoted pieces inside a word are read as
 * commands too (`execSync('node x.js')`), backquoted ones included.
 */
import path from "node:path";
import { shellCommands, type ShellCommand, type ShellWord } from "./review-shell-words.js";

export interface CommandReading {
  /** Named paths, joined to each folder the command runs from (relative POSIX, or absolute as written). */
  readonly paths: readonly string[];
  /** Glob words, joined the same way. */
  readonly globs: readonly string[];
  /** Words that may name a package script (`npm:` and friends stripped, comma lists split). */
  readonly scriptWords: readonly string[];
  readonly scriptGlobs: readonly string[];
  /** Something the review can't model: the source flags every change. */
  readonly unmodelled: boolean;
}

/** Programs that run nothing of the project, so an expansion among their arguments names nothing that runs. */
/** Programs that set the variables they are given from input the review can't know. */
const SETTERS: ReadonlySet<string> = new Set(["read", "mapfile", "readarray", "getopts", "for", "select"]);
const INERT_PROGRAMS: ReadonlySet<string> = new Set(["[", "[[", "test", "echo", "printf", "exit", "return", "true", "false", ":", "shift", "unset", "read", "wait"]);
const KEYWORDS: ReadonlySet<string> = new Set(["if", "then", "elif", "else", "fi", "while", "until", "do", "done", "!", "{", "}", "case", "esac", "in", "time"]);
const ASSIGNMENT = /^([A-Za-z_][A-Za-z0-9_]*)=/u;
const LINT_STAGED_OWN = /^(?:-c|--config|--cwd)/u;
const SCRIPT_PREFIX = /^(?:npm|pnpm|yarn|bun):/u;
const NESTED_QUOTED = /'([^']*)'|"([^"]*)"|`([^`]*)`/gu;
/** Programs that read another command's output only as text: being fed runs nothing. */
const FILTERS: ReadonlySet<string> = new Set(["grep", "egrep", "fgrep", "rg", "head", "tail", "wc", "sort", "uniq", "cut", "tr", "cat", "tee", "column", "nl", "fold", "less", "more"]);
/** Programs that run what they read or find (module comment); find and fd only with their exec options. */
const RUNS_INPUT: ReadonlySet<string> = new Set(["xargs", "parallel"]);
const FIND_EXEC = /^-(?:exec|execdir|ok|okdir)$/u;
const FD_EXEC = /^(?:-[a-zA-Z]*[xX]|--exec(?:-batch)?)(?:=.*)?$/u;
const CONCATENATION = /['"`]\s*\+|\+\s*['"`]/u;
const PY_FROM_IMPORT = /\bfrom\s+([A-Za-z_][\w.]*)\s+import\s+([\w\s,()]+)/gu;
const MAX_DEPTH = 6;
/** A command with more pieces is unmodelled rather than read below each other (pieces², per folder). */
const MAX_PIECES = 32;
const OWN_PATH = /^\$(?:PATH|\{PATH\})$/u;
const PATH_ASSIGNMENT = "PATH=";

const programName = (word: string): string => (word.split(/[\\/]/u).pop() ?? "").toLowerCase().replace(/\.(?:exe|cmd|js)$/u, "");

interface Acc {
  readonly paths: string[];
  readonly globs: string[];
  readonly scriptWords: string[];
  readonly scriptGlobs: string[];
  /** Variables assigned a value the review can't know. */
  readonly tainted: Set<string>;
  bases: string[];
  unmodelled: boolean;
  /** The pieces of the command being read (and of the commands inside its words), for folder options. */
  pieces: Piece[];
  /** The whole script has a sink: no program is inert in it. */
  readonly sink: boolean;
  /** Every command of the text being read that feeds another prints only literal text (`echo "node x" | sh`). */
  knownFeed: boolean;
}

interface Piece {
  readonly text: string;
  readonly glob: boolean;
}

const join = (base: string, word: string): string => (word.startsWith("/") || /^[A-Za-z]:[\\/]/u.test(word) ? word : path.posix.join(base, word));

function addPath(acc: Acc, word: string): void {
  if (word === "") return;
  acc.pieces.push({ text: word, glob: false });
  for (const base of acc.bases) acc.paths.push(join(base, word));
}

function addGlob(acc: Acc, word: string): void {
  acc.pieces.push({ text: word, glob: true });
  for (const base of acc.bases) acc.globs.push(join(base, word));
}

/** Every piece read below every other piece (module comment: folder options). */
function crossPieces(acc: Acc, pieces: readonly Piece[]): void {
  const distinct = [...new Map(pieces.map((piece) => [`${piece.glob ? "g" : "p"}${piece.text}`, piece])).values()];
  if (distinct.length > MAX_PIECES) {
    acc.unmodelled = true;
    return;
  }
  for (const folder of distinct) {
    for (const piece of distinct) {
      if (piece === folder || piece.text.startsWith("/")) continue;
      const joined = path.posix.join(folder.text, piece.text);
      for (const base of acc.bases) (folder.glob || piece.glob ? acc.globs : acc.paths).push(join(base, joined));
    }
  }
}

/** The folders a `PATH=` word puts first; undefined when one of them isn't literal. */
function pathFolders(word: ShellWord): string[] | undefined {
  const parts = word.text.slice(PATH_ASSIGNMENT.length).split(":");
  const own = (part: string): boolean => OWN_PATH.test(part);
  if (word.kind === "glob" || parts.some((part) => !own(part) && /[$`~]/u.test(part))) return undefined;
  return parts.filter((part) => part !== "" && !own(part));
}

const readablePath = (word: ShellWord): boolean => word.text.startsWith(PATH_ASSIGNMENT) && pathFolders(word) !== undefined;

/** A word as script names; a quoted `*` or `?` still names scripts by pattern (`concurrently "npm:lint:*"`). */
function addScriptWord(acc: Acc, word: string): void {
  for (const part of word.split(",")) {
    const name = part.trim().replace(SCRIPT_PREFIX, "");
    if (name === "") continue;
    acc.scriptWords.push(name);
    if (/[*?]/u.test(name)) acc.scriptGlobs.push(name);
  }
}

/** Text read as commands of its own, one level deeper; past MAX_DEPTH it is unmodelled. */
function nestedText(acc: Acc, text: string, depth: number): void {
  if (depth < MAX_DEPTH) readText(acc, text, depth + 1);
  else acc.unmodelled = true;
}

/** Inline code the review can't follow (module comment). */
function opaqueCode(text: string, pieces: readonly string[], templates: readonly string[]): boolean {
  if (!text.includes("(")) return false;
  return pieces.length >= 2 || templates.some((piece) => piece.includes("${")) || CONCATENATION.test(text);
}

/** `from a.b import c, d`: the modules `a.b.c` and `a.b.d` (and `a.b` itself, a word of its own). */
function pythonImports(acc: Acc, text: string): void {
  for (const match of text.matchAll(PY_FROM_IMPORT)) {
    for (const name of (match[2] ?? "").split(/[\s,()]+/u)) if (name !== "") addPath(acc, `${match[1] ?? ""}.${name}`);
  }
}

/** The pieces of a literal or glob word that may name a path or a script (module comment). */
function literalWord(acc: Acc, text: string, depth: number, glob = false): void {
  addScriptWord(acc, text);
  // git runs a `!`-prefixed value as shell text: `!tools/st.sh`.
  if (text.length > 1 && text.startsWith("!")) literalWord(acc, text.slice(1), depth + 1, glob);
  const assignment = ASSIGNMENT.exec(text);
  const value = assignment !== null ? text.slice(assignment[0].length) : text.startsWith("-") ? optionValue(text) : text;
  if (value !== undefined && value !== text) {
    if (value !== "") literalWord(acc, value, depth + 1, glob);
  } else if (value !== undefined) (glob ? addGlob : addPath)(acc, value);
  if (/\s/u.test(text)) nestedText(acc, text, depth);
  const matches = [...text.matchAll(NESTED_QUOTED)];
  const pieces = matches.map((match) => match[1] ?? match[2] ?? match[3] ?? "");
  for (const piece of pieces) {
    addPath(acc, piece);
    if (/\s/u.test(piece)) nestedText(acc, piece, depth);
  }
  if (opaqueCode(text, pieces, matches.flatMap((match) => (match[3] === undefined ? [] : [match[3]])))) acc.unmodelled = true;
  pythonImports(acc, text);
}

/** The value an option carries: after `=`, or after `-X` in an attached short option; undefined for a bare option. */
function optionValue(text: string): string | undefined {
  const equals = text.indexOf("=");
  if (equals >= 0) return text.slice(equals + 1);
  return !text.startsWith("--") && text.length > 2 ? text.slice(2) : undefined;
}

interface Shape {
  readonly assignments: readonly ShellWord[];
  readonly program: ShellWord | undefined;
  readonly rest: readonly ShellWord[];
}

function shapeOf(words: readonly ShellWord[]): Shape {
  let at = 0;
  while (at < words.length && KEYWORDS.has(words[at]?.text ?? "") && words[at]?.kind === "literal") at += 1;
  const start = at;
  while (at < words.length && ASSIGNMENT.test(words[at]?.text ?? "")) at += 1;
  return { assignments: words.slice(start, at), program: words[at], rest: words.slice(at + 1) };
}

const assignedName = (word: ShellWord): string => ASSIGNMENT.exec(word.text)?.[1] ?? "";

/** `export` / `set -a` / prefix assignments carrying a value the review can't know. */
function exportsUnknown(acc: Acc, shape: Shape): boolean {
  const program = shape.program?.kind === "literal" ? shape.program.text : "";
  const unknown = (word: ShellWord): boolean => word.kind === "expanded" && !readablePath(word);
  if (shape.program === undefined) {
    for (const word of shape.assignments) if (unknown(word)) acc.tainted.add(assignedName(word));
    return false;
  }
  if (shape.assignments.some(unknown)) return true;
  if (program === "export" || program === "declare" || program === "typeset") {
    return shape.rest.some((word) => unknown(word) || acc.tainted.has(word.text) || acc.tainted.has(assignedName(word)));
  }
  return program === "set" && acc.tainted.size > 0 && shape.rest.some((word) => /^-[a-z]*a|allexport/u.test(word.text));
}

/** `read X`, `for X in …`: X holds what the review can't know; PATH set that way is unmodelled. */
function setVariables(acc: Acc, shape: Shape): void {
  const names = shape.rest.filter((word) => word.kind === "literal" && /^[A-Za-z_][A-Za-z0-9_]*$/u.test(word.text)).map((word) => word.text);
  for (const name of names) acc.tainted.add(name);
  if (names.includes("PATH")) acc.unmodelled = true;
}

function changeFolder(acc: Acc, shape: Shape): void {
  const target = shape.rest.find((word) => !word.text.startsWith("-") || word.text === "-");
  if (target?.text === "-") return;
  // A bare `cd` goes home, an unquoted `~` is the home folder (an expansion): unknown here.
  if (target === undefined || target.kind !== "literal") {
    acc.unmodelled = true;
    return;
  }
  acc.bases = [...new Set([...acc.bases, ...acc.bases.map((base) => join(base, target.text))])];
}

/** One word of a command; `inert` when the command runs nothing of the project. */
function readWord(acc: Acc, shape: Shape, word: ShellWord, inert: boolean, depth: number): void {
  if (word.kind === "positional") return;
  if (word.text.startsWith(PATH_ASSIGNMENT)) {
    const folders = pathFolders(word);
    if (folders === undefined) acc.unmodelled = true;
    else for (const folder of folders) addGlob(acc, folder);
    if (word.kind !== "literal") return;
  }
  if (word.kind === "expanded") {
    // A standalone assignment only taints its variable (exportsUnknown).
    if (!inert && !(shape.program === undefined && shape.assignments.includes(word))) acc.unmodelled = true;
    return;
  }
  if (word.kind === "glob") {
    addGlob(acc, word.text);
    acc.scriptGlobs.push(word.text.replace(SCRIPT_PREFIX, ""));
    literalWord(acc, word.text, depth, true);
    return;
  }
  literalWord(acc, word.text, depth);
}

/** The command runs what another command prints or finds at run time (module comment). */
function runsInput(command: ShellCommand, shape: Shape, program: string, inert: boolean, knownFeed: boolean): boolean {
  if (command.fed && !INERT_PROGRAMS.has(program) && !FILTERS.has(program) && !knownFeed) return true;
  if (RUNS_INPUT.has(program)) return true;
  if (program === "find" && shape.rest.some((word) => FIND_EXEC.test(word.text))) return true;
  if ((program === "fd" || program === "fdfind") && shape.rest.some((word) => FD_EXEC.test(word.text))) return true;
  return !inert && command.words.some((word) => word.kind !== "expanded" && word.text === "{}");
}

function readCommand(acc: Acc, command: ShellCommand, depth: number): void {
  const shape = shapeOf(command.words);
  if (exportsUnknown(acc, shape)) acc.unmodelled = true;
  const program = shape.program?.kind === "literal" ? programName(shape.program.text) : "";
  const inert = INERT_PROGRAMS.has(program) && !command.piped && !acc.sink;
  if (SETTERS.has(program)) setVariables(acc, shape);
  if (runsInput(command, shape, program, inert, acc.knownFeed)) acc.unmodelled = true;
  const outer = acc.pieces;
  acc.pieces = [];
  let lintStaged = false;
  const before = acc.unmodelled;
  for (const word of command.words) {
    if (lintStaged && LINT_STAGED_OWN.test(word.text)) acc.unmodelled = true;
    if (word.kind !== "expanded" && programName(word.text) === "lint-staged") lintStaged = true;
    readWord(acc, shape, word, inert, depth);
  }
  // A program that runs nothing (no sink anywhere): its literal words are read for paths only, never as
  // unknown code. A word with an expansion keeps its verdict: `${X:-$(…)}` runs what it holds.
  if (inert && command.words.every((word) => word.kind !== "expanded")) acc.unmodelled = before;
  if (program === "path_add") for (const word of shape.rest) if (word.kind === "literal") addGlob(acc, word.text);
  const pieces = acc.pieces;
  acc.pieces = [...outer, ...pieces];
  // Only the outermost command crosses its pieces: an inner one's are crossed with the outer ones.
  if (depth === 0) crossPieces(acc, pieces);
  if (program === "cd" || program === "pushd") changeFolder(acc, shape);
}

function readText(acc: Acc, text: string, depth: number): void {
  const commands = shellCommands(text);
  if (commands === undefined) {
    acc.unmodelled = true;
    return;
  }
  const outer = acc.knownFeed;
  acc.knownFeed = commands.every((command) => (command.fed ? bareProgram(command) : printsLiteral(command)));
  for (const command of commands) readCommand(acc, command, depth);
  acc.knownFeed = outer;
}

/**
 * `echo` / `printf` of literal words with no escape or format (`\`, `%`): what it prints is its own words,
 * already read as text (its words with blanks are read as commands).
 */
function printsLiteral(command: ShellCommand): boolean {
  const first = command.words[0];
  const program = first?.kind === "literal" ? programName(first.text) : "";
  return (program === "echo" || program === "printf") && command.words.every((word) => word.kind === "literal" && !/[\\%]/u.test(word.text));
}

/**
 * A fed command with no word but its literal program (`| sh`): its only input is the feed. Any other word,
 * a redirect target included (`| cat - list.txt`, `| sh < list.txt`, `| tee -a f`), may add a file's text.
 */
const bareProgram = (command: ShellCommand): boolean => command.words.length === 1 && command.words[0]?.kind === "literal";

const freshAcc = (bases: readonly string[], tainted: Set<string>, sink: boolean): Acc => ({
  paths: [], globs: [], scriptWords: [], scriptGlobs: [], tainted, bases: [...new Set(bases)], unmodelled: false, pieces: [], sink, knownFeed: false,
});

const readingOf = (acc: Acc): CommandReading => ({
  paths: [...new Set(acc.paths)],
  globs: [...new Set(acc.globs)],
  scriptWords: [...new Set(acc.scriptWords)],
  scriptGlobs: [...new Set(acc.scriptGlobs)],
  unmodelled: acc.unmodelled,
});

/** What `text` may run, read from each of `folders` (relative to the root, "" is the root). */
export function readCommandText(text: string, folders: readonly string[]): CommandReading {
  const acc = freshAcc(folders, new Set(), false);
  readText(acc, text, 0);
  return readingOf(acc);
}

/**
 * A script read line by line (each logical line's reading, so a risky line can name it), with the folders
 * a `cd` added and the variables an expansion tainted carried to the lines after it. Undefined when a line
 * can't be read on its own (a quote or substitution spans lines): the caller reads the whole text instead.
 */
export function readScriptLines(lines: readonly string[], folders: readonly string[]): readonly CommandReading[] | undefined {
  const parses = lines.map((line) => shellCommands(line));
  if (parses.some((parse) => parse === undefined)) return undefined;
  const sink = parses.some((parse) => parse?.some((command) => command.piped) === true);
  const tainted = new Set<string>();
  let bases: readonly string[] = folders;
  return lines.map((line) => {
    const acc = freshAcc(bases, tainted, sink);
    readText(acc, line, 0);
    bases = acc.bases;
    return readingOf(acc);
  });
}
