/**
 * The inline Markdown matcher as a linear scan (web spec SC-9; S4-R1-09). It finds exactly what this
 * pattern found with global `exec` (tests/web-md-inline.test.ts keeps it as the oracle):
 *
 *   `([^`\n]+)`  |  \*\*(?=\S)([^\n]*?\S)\*\*  |  (?<![\w*])\*(?=[^\s*])([^*\n]*?[^\s*])\*(?![\w*])
 *   | (?<![\w_])_(?=[^\s_])([^_\n]*?[^\s_])_(?![\w_])  |  \[([^\]\n]+)\]\(([^()\s]+)\)
 *
 * The pattern retried its lazy search for a closer at every opener, so a reply full of unclosed `**` or
 * `[` cost quadratic time on each streamed delta. Here each closer comes from a seeker whose answer is
 * reused while the scan moves forward, so the whole pass is linear.
 */
export type InlineMatch =
  | { readonly kind: "code" | "strong" | "em"; readonly start: number; readonly end: number; readonly inner: string }
  | { readonly kind: "link"; readonly start: number; readonly end: number; readonly label: string; readonly href: string };

const SPACE = /\s/;
const WORD = /\w/;
const NONE = -1;

const isSpace = (char: string | undefined): boolean => char !== undefined && SPACE.test(char);
const isSolid = (char: string | undefined): boolean => char !== undefined && !SPACE.test(char);
const isWord = (char: string | undefined): boolean => char !== undefined && WORD.test(char);

/** The first index at or after `from` where `hit` holds, or NONE; called with rising `from`, each answer is found once. */
type Seek = (from: number) => number;

function seeker(text: string, hit: (index: number) => boolean): Seek {
  let askedFrom = 0;
  let found: number | undefined;
  return (from) => {
    if (found !== undefined && from >= askedFrom && (found === NONE || from <= found)) return found;
    let index = from;
    while (index < text.length && !hit(index)) index += 1;
    askedFrom = from;
    found = index < text.length ? index : NONE;
    return found;
  };
}

interface Seekers {
  readonly newline: Seek;
  readonly tick: Seek;
  readonly star: Seek;
  readonly underscore: Seek;
  readonly bracket: Seek;
  /** `**` after a non-space character: where a bold run can close. */
  readonly boldClose: Seek;
  /** A character that ends a link target: `(`, `)` or a space. */
  readonly hrefStop: Seek;
}

function seekers(text: string): Seekers {
  const char = (value: string): Seek => seeker(text, (index) => text[index] === value);
  return {
    newline: char("\n"),
    tick: char("`"),
    star: char("*"),
    underscore: char("_"),
    bracket: char("]"),
    boldClose: seeker(text, (index) => text[index] === "*" && text[index + 1] === "*" && isSolid(text[index - 1])),
    hrefStop: seeker(text, (index) => text[index] === "(" || text[index] === ")" || isSpace(text[index])),
  };
}

/** True when no newline comes after `start` and before `close` (`start` itself is never one). */
const sameLine = (seek: Seekers, start: number, close: number): boolean => {
  const newline = seek.newline(start);
  return newline === NONE || newline > close;
};

function codeAt(text: string, seek: Seekers, start: number): InlineMatch | undefined {
  const close = seek.tick(start + 1);
  if (close === NONE || close === start + 1 || !sameLine(seek, start, close)) return undefined;
  return { kind: "code", start, end: close + 1, inner: text.slice(start + 1, close) };
}

function boldAt(text: string, seek: Seekers, start: number): InlineMatch | undefined {
  if (text[start + 1] !== "*" || !isSolid(text[start + 2])) return undefined;
  const close = seek.boldClose(start + 3);
  if (close === NONE || !sameLine(seek, start, close)) return undefined;
  return { kind: "strong", start, end: close + 2, inner: text.slice(start + 2, close) };
}

/** `*x*` or `_x_`, not inside a word: the closer is the next delimiter, which must end the run. */
function emphasisAt(text: string, seek: Seekers, start: number, delimiter: "*" | "_"): InlineMatch | undefined {
  const before = text[start - 1];
  const first = text[start + 1];
  if (isWord(before) || before === delimiter || !isSolid(first) || first === delimiter) return undefined;
  const close = (delimiter === "*" ? seek.star : seek.underscore)(start + 1);
  if (close === NONE || !sameLine(seek, start, close) || isSpace(text[close - 1])) return undefined;
  const after = text[close + 1];
  if (isWord(after) || after === delimiter) return undefined;
  return { kind: "em", start, end: close + 1, inner: text.slice(start + 1, close) };
}

function linkAt(text: string, seek: Seekers, start: number): InlineMatch | undefined {
  const close = seek.bracket(start + 1);
  if (close === NONE || close === start + 1 || !sameLine(seek, start, close) || text[close + 1] !== "(") return undefined;
  const stop = seek.hrefStop(close + 2);
  if (stop === NONE || stop === close + 2 || text[stop] !== ")") return undefined;
  return { kind: "link", start, end: stop + 1, label: text.slice(start + 1, close), href: text.slice(close + 2, stop) };
}

function matchAt(text: string, seek: Seekers, start: number): InlineMatch | undefined {
  switch (text[start]) {
    case "`":
      return codeAt(text, seek, start);
    case "*":
      return boldAt(text, seek, start) ?? emphasisAt(text, seek, start, "*");
    case "_":
      return emphasisAt(text, seek, start, "_");
    case "[":
      return linkAt(text, seek, start);
    default:
      return undefined;
  }
}

/** Every inline match in `text`, left to right; the scan goes on after each match's end. */
export function inlineMatches(text: string): readonly InlineMatch[] {
  const seek = seekers(text);
  const matches: InlineMatch[] = [];
  let index = 0;
  while (index < text.length) {
    const match = matchAt(text, seek, index);
    if (match === undefined) index += 1;
    else {
      matches.push(match);
      index = match.end;
    }
  }
  return matches;
}
