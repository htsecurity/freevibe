/**
 * The raw scanner of Full mode's closed grammar (full-grammar.ts). One pass over the command string,
 * with a character allowlist instead of a shell parser: anything bash could read in more than one way
 * makes the scan fail, so the caller asks.
 *
 * Accepted: words of ASCII letters, digits and `_ . / : = , + @ -` that do not start with `=`,
 * separated by spaces, joined by `&&` (a chain) and `|` (a pipeline). A leading `=` means nothing in
 * bash, but zsh (EQUALS, on by default) expands `=node` to the path of that program (review C-BYP-1),
 * so it asks whatever the shell. A word may instead be one quoted span, single or double, that
 * covers the whole word and holds no `$`, backquote, backslash, `!`, control, format or separator
 * character (letters, marks, digits, punctuation and symbols of any script are fine). Everything
 * else fails: redirects, `;`, a lone `&`, `||`, `|&`, newlines, tabs, `$`, backquotes, backslashes,
 * braces, globs, `~`, `#`, `!`, parentheses, and a quote glued to other text (`a"b"c`).
 */

export interface GrammarWord {
  /** The word as bash passes it to the command (quotes removed). */
  readonly value: string;
  /** Written as one quoted span: only text slots (patterns, messages) take these. */
  readonly quoted: boolean;
}

/** One simple command of a pipeline. */
export type GrammarSegment = readonly GrammarWord[];
/** `a | b | c`: the segments of one pipeline. */
export type GrammarPipeline = readonly GrammarSegment[];

/** Longer commands ask: no real Full command needs more, and it bounds every later check. */
export const MAX_GRAMMAR_LENGTH = 2048;

const WORD_CHAR = /^[A-Za-z0-9_./:=,+@-]$/u;
/** An unquoted word may not start with `=` (zsh's `=cmd` expansion). */
const WORD_START = /^[A-Za-z0-9_./:,+@-]$/u;
/**
 * Inside quotes: printable ASCII and letters, marks, digits, punctuation and symbols of any script
 * (review R2-4: `¿`, `€`, `—`, `→`, `…`, `✅` in a Spanish commit message), except what bash still
 * reads. Never control or format characters, other spaces (NBSP), line or paragraph separators,
 * private-use or unassigned code points. A quoted path keeps the narrower set (full-grammar-paths.ts).
 */
const QUOTED_CHAR = /^[\p{L}\p{M}\p{N}\p{P}\p{S} -~]$/u;
const QUOTED_FORBIDDEN = new Set(["$", "`", "\\", "!"]);

type Token = { readonly kind: "word"; readonly word: GrammarWord } | { readonly kind: "and" } | { readonly kind: "pipe" };

interface Cursor {
  readonly text: string;
  at: number;
}

/** A quoted span starting at the cursor; undefined when it is unclosed or holds a forbidden character. */
function quotedWord(cursor: Cursor): GrammarWord | undefined {
  const quote = cursor.text[cursor.at] ?? "";
  const close = cursor.text.indexOf(quote, cursor.at + 1);
  if (close < 0) return undefined;
  const inner = cursor.text.slice(cursor.at + 1, close);
  for (const char of inner) if (QUOTED_FORBIDDEN.has(char) || !QUOTED_CHAR.test(char)) return undefined;
  cursor.at = close + 1;
  return { value: inner, quoted: true };
}

function plainWord(cursor: Cursor): GrammarWord {
  const start = cursor.at;
  while (cursor.at < cursor.text.length && WORD_CHAR.test(cursor.text[cursor.at] ?? "")) cursor.at += 1;
  return { value: cursor.text.slice(start, cursor.at), quoted: false };
}

/** After a word: a space, an operator or the end. Anything else (a glued quote, a forbidden character) fails. */
const endsWord = (char: string | undefined): boolean => char === undefined || char === " " || char === "&" || char === "|";

function nextToken(cursor: Cursor): Token | undefined {
  const char = cursor.text[cursor.at] ?? "";
  const next = cursor.text[cursor.at + 1];
  if (char === "&") {
    cursor.at += 2;
    return next === "&" ? { kind: "and" } : undefined;
  }
  if (char === "|") {
    cursor.at += 1;
    return next === "|" || next === "&" ? undefined : { kind: "pipe" };
  }
  const word = char === "'" || char === "\"" ? quotedWord(cursor) : WORD_START.test(char) ? plainWord(cursor) : undefined;
  return word !== undefined && endsWord(cursor.text[cursor.at]) ? { kind: "word", word } : undefined;
}

/** Every token of the command, or undefined at the first character the grammar does not accept. */
function tokens(command: string): readonly Token[] | undefined {
  const cursor: Cursor = { text: command, at: 0 };
  const found: Token[] = [];
  while (cursor.at < command.length) {
    if (command[cursor.at] === " ") {
      cursor.at += 1;
      continue;
    }
    const token = nextToken(cursor);
    if (token === undefined) return undefined;
    found.push(token);
  }
  return found;
}

/**
 * The chain of pipelines a command is made of, or undefined when the grammar does not accept the text.
 * No segment is empty (`ls &&`, `| ls`, `ls | | cat` fail).
 */
export function scanCommand(command: string): readonly GrammarPipeline[] | undefined {
  if (command.length === 0 || command.length > MAX_GRAMMAR_LENGTH) return undefined;
  const all = tokens(command);
  if (all === undefined) return undefined;
  const chain: GrammarPipeline[] = [];
  let pipeline: GrammarSegment[] = [];
  let segment: GrammarWord[] = [];
  for (const token of all) {
    if (token.kind === "word") {
      segment.push(token.word);
      continue;
    }
    if (segment.length === 0) return undefined;
    pipeline.push(segment);
    segment = [];
    if (token.kind === "and") {
      chain.push(pipeline);
      pipeline = [];
    }
  }
  if (segment.length === 0) return undefined;
  return [...chain, [...pipeline, segment]];
}
