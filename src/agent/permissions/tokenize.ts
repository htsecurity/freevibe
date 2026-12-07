/**
 * Command tokenizer (spec §5.3, §5.5).
 *
 * POSIX-style words with single and double quotes and backslash escapes. Unquoted `&&` splits the
 * command into parts. Every other operator makes the command **compound**: `|`, `||`, `;`, `&`,
 * redirections (`>`, `>>`, `<`, here-docs), a backtick, `$(`, `<(`, `>(`, subshell parentheses, a
 * newline or carriage return, a comment, or a cmd-style `%VAR%`. Compound commands always ask and
 * are never granted. The tokenizer is not a shell: whatever it cannot read for sure (an unclosed
 * quote, a trailing backslash, an empty `&&` part) is unparseable and counts as compound, so it
 * fails closed.
 *
 * `$(` and a backtick inside double quotes still run a command, so they count too. Their contents
 * are part of the quoted word and are not split into segments; outside quotes they are.
 */

export type Operator = "&&" | "||" | "|" | ";" | "&" | ">" | "<" | "`" | "$(" | "<(" | ">(" | "(" | ")" | "\n" | "#" | "%VAR%";

export interface WordToken {
  readonly kind: "word";
  /** The source text, quotes and escapes included. */
  readonly raw: string;
  /** The word after quote removal and escapes. */
  readonly value: string;
  readonly start: number;
  readonly end: number;
}

export interface OperatorToken {
  readonly kind: "op";
  readonly op: Operator;
  readonly start: number;
}

export type Token = WordToken | OperatorToken;

export interface CommandPart {
  /** The part's source text, from its first word to its last. */
  readonly text: string;
  readonly words: readonly WordToken[];
}

export type TokenizeError = "unclosed-quote" | "trailing-backslash" | "empty-part";

export interface TokenizedCommand {
  readonly tokens: readonly Token[];
  /** Words between unquoted `&&`. */
  readonly parts: readonly CommandPart[];
  /** Simple commands: words between any two operators (pipeline stages, substitutions). */
  readonly segments: readonly (readonly WordToken[])[];
  /** Every operator seen, including `$(` and backticks inside double quotes. */
  readonly operators: readonly Operator[];
  readonly compound: boolean;
  readonly error?: TokenizeError;
}

const CMD_VARIABLE = /%[A-Za-z_][A-Za-z0-9_]*%/;
const BLANK = new Set([" ", "\t"]);
/** Characters that end an unquoted word. */
const WORD_END = new Set([" ", "\t", "\n", "\r", "|", "&", ";", "<", ">", "(", ")", "`"]);
/** Characters a backslash escapes inside double quotes. */
const DQ_ESCAPABLE = new Set(["$", "`", '"', "\\", "\n"]);

interface Scan {
  readonly tokens: Token[];
  readonly operators: Operator[];
  error?: TokenizeError;
}

/** Reads an operator at `i`; returns its kind and length, or undefined. */
function operatorAt(text: string, i: number): { readonly op: Operator; readonly length: number } | undefined {
  const two = text.slice(i, i + 2);
  const char = text.charAt(i);
  if (two === "&&") return { op: "&&", length: 2 };
  if (two === "||") return { op: "||", length: 2 };
  if (two === "|&") return { op: "|", length: 2 };
  if (two === "&>") return { op: ">", length: 2 };
  if (two === "$(") return { op: "$(", length: 2 };
  if (two === "<(") return { op: "<(", length: 2 };
  if (two === ">(") return { op: ">(", length: 2 };
  if (two === "\r\n") return { op: "\n", length: 2 };
  if (char === ">" || char === "<") return { op: char, length: text.charAt(i + 1) === char ? 2 : 1 };
  if (char === "\r") return { op: "\n", length: 1 };
  if (char === "|" || char === "&" || char === ";" || char === "`" || char === "(" || char === ")" || char === "\n") return { op: char, length: 1 };
  return undefined;
}

/** Reads a double-quoted string starting after its opening quote; returns the value and the index after the closing quote. */
function readDoubleQuoted(text: string, from: number, scan: Scan): { readonly value: string; readonly next: number } {
  let value = "";
  let i = from;
  while (i < text.length) {
    const char = text.charAt(i);
    if (char === '"') return { value, next: i + 1 };
    if (char === "\\" && DQ_ESCAPABLE.has(text.charAt(i + 1))) {
      value += text.charAt(i + 1) === "\n" ? "" : text.charAt(i + 1);
      i += 2;
      continue;
    }
    if (char === "`") scan.operators.push("`");
    if (char === "$" && text.charAt(i + 1) === "(") scan.operators.push("$(");
    value += char;
    i += 1;
  }
  scan.error = "unclosed-quote";
  return { value, next: i };
}

/** Reads one word starting at `start`; returns the token and the index after it. */
function readWord(text: string, start: number, scan: Scan): { readonly token: WordToken; readonly next: number } {
  let value = "";
  let i = start;
  while (i < text.length && !WORD_END.has(text.charAt(i)) && !(text.charAt(i) === "$" && text.charAt(i + 1) === "(")) {
    const char = text.charAt(i);
    if (char === "'") {
      const close = text.indexOf("'", i + 1);
      if (close < 0) {
        scan.error = "unclosed-quote";
        value += text.slice(i + 1);
        i = text.length;
        break;
      }
      value += text.slice(i + 1, close);
      i = close + 1;
    } else if (char === '"') {
      const read = readDoubleQuoted(text, i + 1, scan);
      value += read.value;
      i = read.next;
    } else if (char === "\\") {
      if (i + 1 >= text.length) {
        scan.error = "trailing-backslash";
        i += 1;
        break;
      }
      value += text.charAt(i + 1);
      i += 2;
    } else {
      value += char;
      i += 1;
    }
  }
  return { token: { kind: "word", raw: text.slice(start, i), value, start, end: i }, next: i };
}

/** Index of the next line break (`\n` or `\r`) from `from`, or the end of the text. */
function endOfLine(text: string, from: number): number {
  let i = from;
  while (i < text.length && text.charAt(i) !== "\n" && text.charAt(i) !== "\r") i += 1;
  return i;
}

function scanTokens(command: string): Scan {
  const scan: Scan = { tokens: [], operators: [] };
  let i = 0;
  while (i < command.length) {
    const char = command.charAt(i);
    if (BLANK.has(char)) {
      i += 1;
      continue;
    }
    const op = operatorAt(command, i);
    if (op) {
      scan.tokens.push({ kind: "op", op: op.op, start: i });
      scan.operators.push(op.op);
      i += op.length;
      continue;
    }
    if (char === "#") {
      // A comment runs to the end of the line; bash runs the next line, so it is read too.
      scan.tokens.push({ kind: "op", op: "#", start: i });
      scan.operators.push("#");
      i = endOfLine(command, i);
      continue;
    }
    const word = readWord(command, i, scan);
    scan.tokens.push(word.token);
    i = word.next;
  }
  if (CMD_VARIABLE.test(command)) scan.operators.push("%VAR%");
  return scan;
}

/** Splits the token list into groups of words at every operator for which `splitsAt` is true. */
function splitWords(tokens: readonly Token[], splitsAt: (op: Operator) => boolean): WordToken[][] {
  const groups: WordToken[][] = [[]];
  for (const token of tokens) {
    if (token.kind === "op") {
      if (splitsAt(token.op)) groups.push([]);
    } else {
      groups[groups.length - 1]?.push(token);
    }
  }
  return groups;
}

export function tokenize(command: string): TokenizedCommand {
  const scan = scanTokens(command);
  const partWords = splitWords(scan.tokens, (op) => op === "&&");
  const parts = partWords.map((words): CommandPart => {
    const first = words[0];
    const last = words[words.length - 1];
    return { text: first && last ? command.slice(first.start, last.end) : "", words };
  });
  const emptyPart = scan.operators.includes("&&") && parts.some((part) => part.words.length === 0);
  const error = scan.error ?? (emptyPart ? "empty-part" : undefined);
  const segments = splitWords(scan.tokens, () => true).filter((segment) => segment.length > 0);
  const compound = error !== undefined || scan.operators.some((op) => op !== "&&");
  return { tokens: scan.tokens, parts, segments, operators: scan.operators, compound, ...(error ? { error } : {}) };
}

/* ───────────────────────── PowerShell (§5.5) ───────────────────────── */

export interface PowerShellCommand {
  /** Contains `;`, `|`, `$(`, `&`, `>`, `<` or a line break: never granted, by exact string or otherwise. */
  readonly compound: boolean;
  /** Whitespace-separated words with surrounding quotes removed, for the red-list token match only. */
  readonly words: readonly string[];
  /** The same words cut at `;`, `|`, `&`, parentheses, `$(` and line breaks, so every statement and pipeline stage is matched. */
  readonly segments: readonly (readonly string[])[];
}

const POWERSHELL_COMPOUND = /[;|&<>\n\r]|\$\(/;
const POWERSHELL_SEPARATORS = /[;|&\n\r()]|\$\(/;
const SURROUNDING_QUOTES = /^["']+|["']+$/g;

const powerShellWords = (text: string): string[] =>
  text
    .split(/\s+/)
    .map((word) => word.replace(SURROUNDING_QUOTES, ""))
    .filter((word) => word.length > 0);

/** PowerShell needs no parsing: the grant key is the exact string, and the red list only warns. */
export function tokenizePowerShell(command: string): PowerShellCommand {
  const segments = command
    .split(POWERSHELL_SEPARATORS)
    .map(powerShellWords)
    .filter((segment) => segment.length > 0);
  return { compound: POWERSHELL_COMPOUND.test(command), words: powerShellWords(command), segments };
}
