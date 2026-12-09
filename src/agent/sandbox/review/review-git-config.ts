/**
 * A strict reader of git's config file syntax for the apply review (review-git.ts): it reads a file the
 * way git's config.c does (git_parse_source, get_base_var, get_value, parse_value) or not at all.
 *  - A leading UTF-8 BOM is skipped; `\r\n` counts as `\n`; `#` and `;` start a comment outside quotes.
 *  - `[section]`, `[section "subsection"]` (`\` keeps the next character) and the old `[section.sub]`;
 *    section and key names are case-insensitive; a key may follow its header on the same line.
 *  - A value drops leading and trailing blanks, keeps inner blanks as written, `"` toggles quoting,
 *    `\"`, `\\`, `\n`, `\t`, `\b` are escapes and `\` at the end of a line continues it.
 *  - A key without `=` has no value (git's boolean true).
 * Anything else git rejects (an unknown escape, an unclosed quote or header, a bad character) makes the
 * whole file unparseable: the caller fails closed. Stricter than git on purpose: a key before any section
 * (git skips it) is unparseable too. Checked against `git config -f` (git 2.54) in the round-3 probes.
 */

export interface GitConfigEntry {
  /** Lowercased. */
  readonly section: string;
  /** As written (quoted form) or lowercased (old dotted form); undefined when there is none. */
  readonly subsection: string | undefined;
  /** Lowercased. */
  readonly key: string;
  /** Undefined for a key without `=`. */
  readonly value: string | undefined;
}

interface Cursor {
  readonly text: string;
  at: number;
}

interface Section {
  readonly section: string;
  readonly subsection: string | undefined;
}

const EOF = "";
const VALUE_ESCAPES: Readonly<Record<string, string>> = { t: "\t", b: "\b", n: "\n", "\\": "\\", '"': '"' };

const isAlpha = (char: string): boolean => /^[A-Za-z]$/u.test(char);
const isKeyChar = (char: string): boolean => /^[A-Za-z0-9-]$/u.test(char);
/** git's sane_ctype isspace: space, tab, CR (LF ends a line); `\v` and `\f` are kept in values, as git keeps them. */
const isSpace = (char: string): boolean => char === " " || char === "\t" || char === "\r";

/** The next character, `\r\n` read as `\n`, EOF as "". */
function next(cursor: Cursor): string {
  const char = cursor.text[cursor.at] ?? EOF;
  if (char === EOF) return EOF;
  cursor.at += 1;
  if (char === "\r" && cursor.text[cursor.at] === "\n") {
    cursor.at += 1;
    return "\n";
  }
  return char;
}

/** `"subsection"]` after `[name `: undefined when git would reject it. */
function quotedSubsection(cursor: Cursor): string | undefined {
  let char = next(cursor);
  while (isSpace(char)) char = next(cursor);
  if (char !== '"') return undefined;
  let name = "";
  for (;;) {
    char = next(cursor);
    if (char === EOF || char === "\n") return undefined;
    if (char === '"') break;
    if (char === "\\") {
      char = next(cursor);
      if (char === EOF || char === "\n") return undefined;
    }
    name += char;
  }
  return next(cursor) === "]" ? name : undefined;
}

/** A section header after its `[`: undefined when git would reject it. */
function header(cursor: Cursor): Section | undefined {
  let name = "";
  for (;;) {
    const char = next(cursor);
    if (char === EOF || char === "\n") return undefined;
    if (char === "]") break;
    if (isSpace(char)) {
      if (name === "") return undefined;
      const subsection = quotedSubsection(cursor);
      return subsection === undefined ? undefined : { section: name.toLowerCase(), subsection };
    }
    if (!isKeyChar(char) && char !== ".") return undefined;
    name += char;
  }
  const lowered = name.toLowerCase();
  const dot = lowered.indexOf(".");
  if (lowered === "" || dot === 0) return undefined;
  return dot < 0 ? { section: lowered, subsection: undefined } : { section: lowered.slice(0, dot), subsection: lowered.slice(dot + 1) };
}

/** A value after its `=` (git's parse_value): undefined when git would reject it. */
function value(cursor: Cursor): string | undefined {
  let out = "";
  let quoted = false;
  let comment = false;
  // Blanks outside quotes wait here: kept as written between words, dropped at either end (git 2.54).
  let blanks = "";
  for (;;) {
    let char = next(cursor);
    if (char === EOF || char === "\n") return quoted ? undefined : out;
    if (comment) continue;
    if (isSpace(char) && !quoted) {
      if (out !== "") blanks += char;
      continue;
    }
    if (!quoted && (char === ";" || char === "#")) {
      comment = true;
      continue;
    }
    out += blanks;
    blanks = "";
    if (char === "\\") {
      char = next(cursor);
      if (char === "\n") continue;
      const escaped = VALUE_ESCAPES[char];
      if (escaped === undefined) return undefined;
      out += escaped;
      continue;
    }
    if (char === '"') {
      quoted = !quoted;
      continue;
    }
    out += char;
  }
}

/** A key and its value, its first letter already read: undefined when git would reject it. */
function entry(cursor: Cursor, section: Section, first: string): GitConfigEntry | undefined {
  let key = first;
  let char = next(cursor);
  while (isKeyChar(char)) {
    key += char;
    char = next(cursor);
  }
  while (char === " " || char === "\t") char = next(cursor);
  const base = { section: section.section, subsection: section.subsection, key: key.toLowerCase() };
  if (char === EOF || char === "\n") return { ...base, value: undefined };
  if (char !== "=") return undefined;
  const read = value(cursor);
  return read === undefined ? undefined : { ...base, value: read };
}

/** Every entry of a git config text in file order; undefined when git would not read the file. */
export function parseGitConfig(text: string): readonly GitConfigEntry[] | undefined {
  const cursor: Cursor = { text: text.replace(/^\uFEFF/u, ""), at: 0 };
  const entries: GitConfigEntry[] = [];
  let section: Section | undefined;
  let comment = false;
  for (;;) {
    const char = next(cursor);
    if (char === EOF) return entries;
    if (char === "\n") {
      comment = false;
      continue;
    }
    if (comment || isSpace(char)) continue;
    if (char === "#" || char === ";") {
      comment = true;
      continue;
    }
    if (char === "[") {
      section = header(cursor);
      if (section === undefined) return undefined;
      continue;
    }
    if (!isAlpha(char) || section === undefined) return undefined;
    const read = entry(cursor, section, char);
    if (read === undefined) return undefined;
    entries.push(read);
  }
}
