/**
 * Simple commands of a tokenized command line, as the shell runs them: redirection targets and fd
 * numbers are not commands (`cat a > out.txt 2>&1` is one command, `cat a`), and each command knows
 * where its stdin comes from, so code fed to an interpreter on stdin is seen (audit 2026-12-07 §3.1).
 */
import type { Token, TokenizedCommand } from "./tokenize.js";
import { awaitsCommandName } from "./wrappers.js";

/** Where a command's stdin comes from, besides the terminal. */
export type StdinSource = "none" | "pipe" | "file" | "heredoc" | "herestring";

export interface SimpleCommand {
  readonly words: readonly string[];
  readonly stdin: StdinSource;
  /** An argument bash rewrites before the command sees it (`$X`, `$'…'`, `{a,b}`, a leading glob, `$(…)`, a backquote). */
  readonly rewritten?: boolean;
  /** A redirection to `/dev/tcp/…` or `/dev/udp/…`: bash opens a network connection. */
  readonly networkRedirect?: boolean;
  /** Files written by `>`/`>>` redirections, as words after quote removal. */
  readonly outputs?: readonly string[];
  /**
   * A redirect target or here-string word bash computes (`$`, a backquote, a brace, a `$(…)`): what it
   * names can't be read. 474366b read such a word as a computed command name (red, hidden); kept so no
   * red label is lost (slice C rebuild).
   */
  readonly computedRedirect?: boolean;
  /**
   * Its name is the output of a `$(…)` or backquote that opened where a command name goes (`$(echo rm)
   * -rf x`, `x=1 \`printf git\` push`): what runs can't be read. The rest of the words follow the `)`.
   */
  readonly computedName?: boolean;
}

const FD_NUMBER = /^\d+$/u;

const NETWORK_DEVICE = /^\/dev\/(tcp|udp)\//u;
const NETWORK_PREFIXES = ["/dev/tcp/", "/dev/udp/"];
/** Where bash starts rewriting a target: a `$`, a backquote, a brace list or a glob, anywhere in it. */
const COMPUTED = /[$`{*?[]/u;

/**
 * Whether a redirect target may name /dev/tcp or /dev/udp once bash has expanded it: it does as
 * written, or the text before the first part bash computes (`/dev/$X/h/80`, `$d`, `/dev/tcp$(…)`)
 * could still grow into one. bash matches the expanded string, so `logs/$X` never can.
 */
function mayBeNetworkDevice(value: string, computedTail: boolean): boolean {
  if (NETWORK_DEVICE.test(value)) return true;
  const cut = value.search(COMPUTED);
  if (cut < 0 && !computedTail) return false;
  const prefix = cut < 0 ? value : value.slice(0, cut);
  return NETWORK_PREFIXES.some((device) => device.startsWith(prefix));
}

const isSubstitution = (token: Token | undefined): boolean => token?.kind === "op" && (token.op === "$(" || token.op === "`");
/** What bash computes in a redirect word: a parameter, a substitution or a brace list. */
const COMPUTED_WORD = /[$`{}]/u;

interface Builder {
  readonly done: SimpleCommand[];
  words: string[];
  stdin: StdinSource;
  rewritten: boolean;
  networkRedirect: boolean;
  computedRedirect: boolean;
  computedName: boolean;
  outputs: string[];
}

/** Operators that open a group closed by `)`, and whether a `$(` opened where the command name goes. */
type Opened = { readonly op: string; readonly computedName: boolean };

function flush(builder: Builder, next: StdinSource): void {
  const { words, stdin, rewritten, networkRedirect, computedRedirect, computedName, outputs } = builder;
  if (words.length > 0 || networkRedirect || computedRedirect || computedName || outputs.length > 0) {
    builder.done.push({ words, stdin, rewritten, networkRedirect, computedRedirect, outputs, ...(computedName ? { computedName } : {}) });
  }
  builder.words = [];
  builder.outputs = [];
  builder.stdin = next;
  builder.rewritten = false;
  builder.networkRedirect = false;
  builder.computedRedirect = false;
  builder.computedName = false;
}

/**
 * Whether bash rewrites a word before the command sees it: a `$` outside single quotes (`$X`, `$'…'`,
 * `"$P"`), an unquoted brace list (`{--pre,}`), or an unquoted glob at the start (`*`, `--pr[e]`), which
 * can expand to a file named like a flag.
 */
export function isRewritten(raw: string): boolean {
  let quote: "" | "'" | '"' = "";
  let braces = false;
  const flagLike = raw.startsWith("-");
  let onlyDashesBefore = true;
  for (let i = 0; i < raw.length; i += 1) {
    const char = raw.charAt(i);
    const leading = onlyDashesBefore;
    onlyDashesBefore &&= char === "-";
    if (quote === "'") {
      if (char === "'") quote = "";
    } else if (char === "\\") {
      i += 1;
    } else if (char === "$") {
      return true;
    } else if (quote === '"') {
      if (char === '"') quote = "";
    } else if (char === "'" || char === '"') {
      quote = char;
    } else if (char === "{") {
      braces = true;
    } else if (braces && (char === "," || (char === "." && raw.charAt(i + 1) === "."))) {
      return true;
    } else if ("*?[".includes(char) && (leading || flagLike)) {
      return true;
    }
  }
  return false;
}

/** What a `<` at `start` is: `<`, `<<` (heredoc) or `<<<` (here-string), read from the source text. */
function inputKind(command: string, start: number): StdinSource {
  if (command.charAt(start + 1) !== "<") return "file";
  return command.charAt(start + 2) === "<" ? "herestring" : "heredoc";
}

/**
 * Index after a redirection's target (skips `&`, `>` and `<` glued to it: `>&2`, `&>>`, `<<<`, `<>`, and
 * the `|` of noclobber `>|`); marks a possible network device, a computed word, and records a file
 * written. A heredoc delimiter or here-string text (`isPath` false) is no path.
 */
function skipTarget(tokens: readonly Token[], from: number, builder: Builder, isPath: boolean, isOutput: boolean, command: string): number {
  let i = from;
  const noclobber = tokens[from];
  if (isOutput && noclobber?.kind === "op" && noclobber.op === "|" && command.charAt(noclobber.start - 1) === ">") i += 1;
  while (i < tokens.length) {
    const token = tokens[i];
    if (token?.kind !== "op" || (token.op !== "&" && token.op !== ">" && token.op !== "<")) break;
    i += 1;
  }
  const target = tokens[i];
  if (isSubstitution(target)) builder.computedRedirect = true;
  if (isPath && isSubstitution(target)) builder.networkRedirect = true;
  if (target?.kind !== "word") return i;
  if (COMPUTED_WORD.test(target.value)) builder.computedRedirect = true;
  const next = tokens[i + 1];
  const computedTail = isSubstitution(next) && next?.start === target.end;
  if (isPath && mayBeNetworkDevice(target.value, computedTail)) builder.networkRedirect = true;
  if (isOutput) builder.outputs.push(target.value);
  return i + 1;
}

/** A word that is the fd number of the redirection right after it (`2>`, `0<`). */
function isFdNumber(tokens: readonly Token[], i: number): boolean {
  const word = tokens[i];
  const next = tokens[i + 1];
  return word?.kind === "word" && next?.kind === "op" && (next.op === ">" || next.op === "<") && word.end === next.start && FD_NUMBER.test(word.value);
}

/** The simple commands of `tokenized` (the tokens of `command`), redirections attached to their command. */
export function simpleCommands(command: string, tokenized: Pick<TokenizedCommand, "tokens">): readonly SimpleCommand[] {
  const { tokens } = tokenized;
  const builder: Builder = { done: [], words: [], stdin: "none", rewritten: false, networkRedirect: false, computedRedirect: false, computedName: false, outputs: [] };
  const opened: Opened[] = [];
  let insideBackquote = false;
  let i = 0;
  while (i < tokens.length) {
    const token = tokens[i];
    if (token === undefined) break;
    if (token.kind === "word") {
      if (!isFdNumber(tokens, i)) {
        if (builder.words.length > 0 && isRewritten(token.raw)) builder.rewritten = true;
        builder.words.push(token.value);
      }
      i += 1;
    } else if (token.op === ">") {
      i = skipTarget(tokens, i + 1, builder, true, true, command);
    } else if (token.op === "<") {
      const kind = inputKind(command, token.start);
      if (builder.stdin !== "pipe" || kind !== "file") builder.stdin = kind;
      const readWrite = command.charAt(token.start + 1) === ">";
      i = skipTarget(tokens, i + 1, builder, kind === "file", readWrite, command);
    } else {
      const opensSubstitution = token.op === "$(" || (token.op === "`" && !insideBackquote);
      const closesBackquote = token.op === "`" && insideBackquote;
      if (token.op === "`") insideBackquote = !insideBackquote;
      if (opensSubstitution && builder.words.length > 0) builder.rewritten = true;
      // A `$(` glued to the word before it (`x=$(…)`, `v$(…)`) is part of that word, not a new one.
      const previous = tokens[i - 1];
      const glued = previous?.kind === "word" && previous.end === token.start;
      const namePosition = !glued && awaitsCommandName(builder.words);
      if (opensSubstitution || token.op === "(" || token.op === "<(" || token.op === ">(") opened.push({ op: token.op, computedName: opensSubstitution && namePosition });
      const closed = token.op === ")" || closesBackquote ? opened.pop() : undefined;
      flush(builder, token.op === "|" ? "pipe" : "none");
      if (closed?.computedName === true) builder.computedName = true;
      i += 1;
    }
  }
  flush(builder, "none");
  return builder.done;
}

/** `$(` or a backquote inside double quotes: a command the tokenizer kept inside a word, never read. */
export function hasQuotedSubstitution(tokenized: Pick<TokenizedCommand, "tokens" | "operators">): boolean {
  const counted = (ops: readonly string[]): number => ops.filter((op) => op === "$(" || op === "`").length;
  const fromTokens = tokenized.tokens.flatMap((token) => (token.kind === "op" ? [token.op] : []));
  return counted(tokenized.operators) > counted(fromTokens);
}
