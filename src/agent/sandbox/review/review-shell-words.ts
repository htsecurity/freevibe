/**
 * The words of a shell command as sh splits them, for the apply review's hook table (flags-hooks.ts).
 * Pure. Read like POSIX sh: `\`-newline joins lines; `;`, `&`, `|`, `(`, `)` and newlines end a simple
 * command; `<` and `>` end a word (`>&`, `<&`, `>|` and `&>` are redirections too); blanks split words; `'…'` keeps everything, `"…"` keeps blanks and
 * honours `\` before `$`, `` ` ``, `"`, `\` and newline; an unquoted `\` keeps the next character; `#` at
 * the start of a word starts a comment.
 *
 * What the review can't know is marked, never dropped: a word with a parameter, command or arithmetic
 * expansion (`$x`, `${x}`, `$(…)`, `` `…` ``) is `expanded`, except a word that is exactly one positional
 * or special parameter (`$1`, `"$@"`, `${2}`), whose value git or the shell supplies (`positional`). The
 * command inside a `$(…)` or `` `…` `` is returned as a command of its own, since it runs too. An unquoted
 * `*`, `?` or `[` makes a word a `glob`, and so does an unquoted brace group with `,` or `..` (bash, which
 * is macOS `/bin/sh`, expands `tools/{a,b}.js`). bash's `$'…'` and `$"…"` are expansions. When the text
 * (or a substitution in it) has a sink anywhere, every command of it is `piped`: a pipe, a process
 * substitution, or output redirected to a file (`> f`, `>> f`, `>| f`, `&> f`, `>&f`; not `>&2`, `>&-` or
 * `> /dev/null`). Per text, not per command, so `{ echo "$X"; } | sh`, `if …; then echo "$X"; fi | sh` and
 * `exec > f` can't hide one. A quote or substitution left open makes the whole text unmodelled.
 * Round 5 (S9R2-05/08): a quoted `*`, `?` or `[` makes a word a `glob` too (the program it is given may
 * expand it: `node --test 'tools/*.js'`); an unquoted `~` at the start of a word or after `=` or `:` is
 * the home folder, an expansion like `$HOME`. A command is `fed` when what it reads comes from another
 * command at run time: the command after a pipe (and every later one when that command is a compound
 * one: `| while …`, `| { … }`, `| ( … )`), one given a process substitution (`sh <(…)`), and the command
 * inside an output process substitution (`tee >(sh)`). A command inside a parameter expansion
 * (`${X:-$(…)}`) makes the text unmodelled.
 */

export interface ShellWord {
  /** Quotes and escapes removed; each expansion kept as written (`$x`). */
  readonly text: string;
  readonly kind: "literal" | "glob" | "positional" | "expanded";
}

export interface ShellCommand {
  readonly words: readonly ShellWord[];
  /** The text it sits in sends output into a command or a file somewhere (module comment). */
  readonly piped: boolean;
  /** What it reads comes from another command at run time (module comment). */
  readonly fed: boolean;
}

/** The simple commands of a text, in order (substitutions after the command they sit in), or undefined when unmodelled. */
export type ShellParse = readonly ShellCommand[] | undefined;

const SPECIAL_PARAMETER = /^(?:[0-9@*#?$!-]|\{[0-9]+\}|\{[@*#?$!-]\})$/u;
/** After a `>`: the output goes to a file descriptor or nowhere (`>&2`, `>&-`, `> /dev/null`), or a process substitution follows. */
const HARMLESS_REDIRECT = /^[>|]?[ \t]*(?:&(?:[0-9]+|-)(?![^\s;&|)])|\/dev\/null(?![^\s;&|)])|\()/u;
const OPERATORS = new Set([";", "&", "|", "(", ")", "\n"]);
const WORD_BREAKS = new Set(["<", ">"]);
const BLANKS = new Set([" ", "\t", "\r"]);
const GLOB_CHARS = new Set(["*", "?", "["]);
const DOUBLE_QUOTE_ESCAPES = new Set(["$", "`", '"', "\\"]);

interface Cursor {
  readonly text: string;
  at: number;
}

interface Building {
  text: string;
  /** The word's unquoted characters, quoted ones as a placeholder (for brace expansion). */
  bare: string;
  started: boolean;
  glob: boolean;
  /** A quoted `*`, `?` or `[` (module comment). */
  quotedGlob: boolean;
  /** Number of expansions, and whether one of them is a lone special parameter. */
  expansions: number;
  special: boolean;
  /** Characters other than the expansions. */
  literalChars: number;
}

const freshWord = (): Building => ({ text: "", bare: "", started: false, glob: false, quotedGlob: false, expansions: 0, special: false, literalChars: 0 });
/** Compound commands: the input of one that is fed reaches every command inside it. */
const COMPOUND_STARTS: ReadonlySet<string> = new Set(["if", "while", "until", "for", "case", "select", "{", "!"]);
/** A brace group bash expands: a `,` or a `..` inside unquoted braces. */
const BRACE_EXPANSION = /\{[^{}]*(?:,|\.\.)[^{}]*\}/u;

function wordOf(word: Building): ShellWord {
  if (word.expansions === 1 && word.special && word.literalChars === 0) return { text: word.text, kind: "positional" };
  if (word.expansions > 0) return { text: word.text, kind: "expanded" };
  // `[` and `[[` alone are the test command, not a pattern.
  const glob = ((word.glob || word.quotedGlob) && word.text !== "[" && word.text !== "[[") || BRACE_EXPANSION.test(word.bare);
  return { text: word.text, kind: glob ? "glob" : "literal" };
}

/** The text up to the `close` that balances `open` (quotes respected), the cursor after it; undefined when unbalanced. */
function balanced(cursor: Cursor, open: string, close: string): string | undefined {
  let depth = 1;
  let quote = "";
  const start = cursor.at;
  while (cursor.at < cursor.text.length) {
    const char = cursor.text[cursor.at] ?? "";
    cursor.at += 1;
    if (char === "\\" && quote !== "'") {
      cursor.at += 1;
      continue;
    }
    if (quote !== "") {
      if (char === quote) quote = "";
      continue;
    }
    if (char === "'" || char === '"') quote = char;
    else if (char === open) depth += 1;
    else if (char === close && (depth -= 1) === 0) return cursor.text.slice(start, cursor.at - 1);
  }
  return undefined;
}

/** A backquoted command after its opening backquote; undefined when unclosed. */
function backquoted(cursor: Cursor): string | undefined {
  let body = "";
  while (cursor.at < cursor.text.length) {
    const char = cursor.text[cursor.at] ?? "";
    cursor.at += 1;
    if (char === "`") return body;
    if (char === "\\" && cursor.at < cursor.text.length) {
      body += cursor.text[cursor.at] ?? "";
      cursor.at += 1;
      continue;
    }
    body += char;
  }
  return undefined;
}

/** bash's `$'…'` after its `$'`: the cursor after the closing quote; false when unclosed. */
function ansiQuoted(cursor: Cursor, word: Building): boolean {
  const start = cursor.at;
  while (cursor.at < cursor.text.length) {
    const char = cursor.text[cursor.at] ?? "";
    cursor.at += 1;
    if (char === "\\") cursor.at += 1;
    else if (char === "'") {
      word.text += `$'${cursor.text.slice(start, cursor.at - 1)}'`;
      word.expansions += 1;
      return true;
    }
  }
  return false;
}

/** After a `$`: records the expansion; returns the commands it runs, or undefined when unclosed or not modelled. */
function expansion(cursor: Cursor, word: Building, quoted: boolean): string[] | undefined {
  const next = cursor.text[cursor.at] ?? "";
  if (!quoted && next === "'") {
    cursor.at += 1;
    return ansiQuoted(cursor, word) ? [] : undefined;
  }
  if (!quoted && next === '"') {
    // bash's locale string: read as a double-quoted string, its text not known for sure.
    word.expansions += 1;
    return [];
  }
  if (next === "(") {
    cursor.at += 1;
    const body = balanced(cursor, "(", ")");
    if (body === undefined) return undefined;
    word.text += `$(${body})`;
    word.expansions += 1;
    return [body];
  }
  if (next === "{") {
    cursor.at += 1;
    const body = balanced(cursor, "{", "}");
    // A command inside a parameter expansion (`${X:-$(…)}`, `${X:-`…`}`) runs too: not modelled (S9 sec round 5).
    if (body === undefined || /\$\(|`|[<>]\(/u.test(body)) return undefined;
    word.text += `\${${body}}`;
    word.expansions += 1;
    word.special ||= SPECIAL_PARAMETER.test(`{${body}}`);
    return [];
  }
  const name = /^(?:[A-Za-z_][A-Za-z0-9_]*|[0-9@*#?$!-])/u.exec(cursor.text.slice(cursor.at))?.[0];
  if (name === undefined) {
    word.text += "$";
    word.literalChars += 1;
    return [];
  }
  cursor.at += name.length;
  word.text += `$${name}`;
  word.expansions += 1;
  word.special ||= SPECIAL_PARAMETER.test(name);
  return [];
}

interface State {
  readonly cursor: Cursor;
  readonly commands: ShellCommand[];
  readonly nested: string[];
  current: ShellWord[];
  word: Building;
  /** The text has a sink (module comment). */
  sink: boolean;
  /** The next command reads a pipe; every later one does (a fed compound command); the current one reads a process substitution. */
  feedNext: boolean;
  feedRest: boolean;
  feedCurrent: boolean;
}

function endWord(state: State): void {
  if (state.word.started) state.current.push(wordOf(state.word));
  state.word = freshWord();
}

function endCommand(state: State): void {
  endWord(state);
  if (state.current.length > 0) {
    const fed = state.feedNext || state.feedRest || state.feedCurrent;
    const first = state.current[0];
    if (state.feedNext && first?.kind === "literal" && COMPOUND_STARTS.has(first.text)) state.feedRest = true;
    state.commands.push({ words: state.current, piped: false, fed });
    state.feedNext = false;
  }
  state.feedCurrent = false;
  state.current = [];
}

const addChar = (word: Building, char: string, quoted = true): void => {
  word.text += char;
  word.bare += quoted ? "\u0001" : char;
  word.started = true;
  word.literalChars += 1;
  if (quoted && GLOB_CHARS.has(char)) word.quotedGlob = true;
};

/** bash's tilde prefix: an unquoted `~` starting a word or following an unquoted `=` or `:` (module comment). */
const isTildePrefix = (word: Building): boolean => !word.started || word.bare.endsWith("=") || word.bare.endsWith(":");

/** Inside `"…"` after its opening quote; false when unclosed. */
function doubleQuoted(state: State): boolean {
  const { cursor, word } = state;
  word.started = true;
  while (cursor.at < cursor.text.length) {
    const char = cursor.text[cursor.at] ?? "";
    cursor.at += 1;
    if (char === '"') return true;
    if (char === "\\") {
      const next = cursor.text[cursor.at] ?? "";
      if (next === "\n") cursor.at += 1;
      else if (DOUBLE_QUOTE_ESCAPES.has(next)) {
        addChar(word, next);
        cursor.at += 1;
      } else addChar(word, char);
      continue;
    }
    if (char === "$" || char === "`") {
      const ran = char === "$" ? expansion(cursor, word, true) : substitution(cursor, word);
      if (ran === undefined) return false;
      state.nested.push(...ran);
      continue;
    }
    addChar(word, char);
  }
  return false;
}

function substitution(cursor: Cursor, word: Building): string[] | undefined {
  const body = backquoted(cursor);
  if (body === undefined) return undefined;
  word.text += `\`${body}\``;
  word.expansions += 1;
  return [body];
}

/** One unquoted character; false when the text can't be modelled. */
function step(state: State, char: string): boolean {
  const { cursor } = state;
  if (char === "\\") {
    const next = cursor.text[cursor.at] ?? "";
    cursor.at += 1;
    if (next !== "\n" && next !== "") addChar(state.word, next, true);
    return true;
  }
  if (char === "#" && !state.word.started) {
    while (cursor.at < cursor.text.length && cursor.text[cursor.at] !== "\n") cursor.at += 1;
    return true;
  }
  if (char === "&" && cursor.text[cursor.at] === ">") {
    // bash's `&> f` / `&>> f`: a redirection of both outputs, not a background `&`.
    cursor.at += 1;
    if (!HARMLESS_REDIRECT.test(cursor.text.slice(cursor.at))) state.sink = true;
    endWord(state);
  } else if (OPERATORS.has(char)) {
    const previous = cursor.text[cursor.at - 2] ?? "";
    const next = cursor.text[cursor.at] ?? "";
    const pipe = char === "|" && previous !== "|" && next !== "|";
    if (pipe) state.sink = true;
    if (char === "(" && (previous === "<" || previous === ">")) state.sink = true;
    // `sh <(…)`: the command before reads it; `tee >(sh)`: the command inside reads the output.
    if (char === "(" && previous === "<") state.feedCurrent = true;
    endCommand(state);
    if (pipe || (char === "(" && previous === ">")) state.feedNext = true;
    // `| ( … )`: every command of the subshell reads the pipe.
    if (char === "(" && state.feedNext && previous !== "<" && previous !== ">") state.feedRest = true;
  } else if (BLANKS.has(char) || WORD_BREAKS.has(char)) {
    if (char === ">" && !HARMLESS_REDIRECT.test(cursor.text.slice(cursor.at))) state.sink = true;
    endWord(state);
    // `>&2`, `<&0` and `>|` are redirections, not a background `&` or a pipe.
    const next = cursor.text[cursor.at] ?? "";
    if (next === "&" || (char === ">" && next === "|")) cursor.at += 1;
  }
  else if (char === "'") {
    const close = cursor.text.indexOf("'", cursor.at);
    if (close < 0) return false;
    state.word.started = true;
    if ([...cursor.text.slice(cursor.at, close)].some((quoted) => GLOB_CHARS.has(quoted))) state.word.quotedGlob = true;
    state.word.text += cursor.text.slice(cursor.at, close);
    state.word.bare += "\u0001".repeat(close - cursor.at);
    state.word.literalChars += close - cursor.at;
    cursor.at = close + 1;
  } else if (char === '"') return doubleQuoted(state);
  else if (char === "$" || char === "`") {
    state.word.started = true;
    const ran = char === "$" ? expansion(cursor, state.word, false) : substitution(cursor, state.word);
    if (ran === undefined) return false;
    state.nested.push(...ran);
  } else if (char === "~" && isTildePrefix(state.word)) {
    state.word.started = true;
    state.word.text += char;
    state.word.bare += char;
    state.word.expansions += 1;
  } else {
    if (GLOB_CHARS.has(char)) state.word.glob = true;
    addChar(state.word, char, false);
  }
  return true;
}

const MAX_NESTING = 8;

/** The simple commands of `text` (module comment); undefined when a quote or substitution is left open. */
export function shellCommands(text: string, depth = 0): ShellParse {
  if (depth > MAX_NESTING) return undefined;
  const state: State = { cursor: { text, at: 0 }, commands: [], nested: [], current: [], word: freshWord(), sink: false, feedNext: false, feedRest: false, feedCurrent: false };
  while (state.cursor.at < text.length) {
    const char = text[state.cursor.at] ?? "";
    state.cursor.at += 1;
    if (!step(state, char)) return undefined;
  }
  endCommand(state);
  const inner = state.nested.map((body) => shellCommands(body, depth + 1));
  if (inner.some((parse) => parse === undefined)) return undefined;
  const all = [...state.commands, ...inner.flatMap((parse) => parse ?? [])];
  const sink = state.sink || all.some((command) => command.piped);
  return sink ? all.map((command) => ({ ...command, piped: true })) : all;
}
