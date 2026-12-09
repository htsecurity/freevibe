/**
 * Shell words the classifier does not try to expand (S2-R2-01/02, PENDIENTE "S2, ~15:25" lead direction:
 * do not match globs). Any of these could name a protected folder, so the command is red:
 *  - an unquoted glob or brace list in a word: `*`, `?`, `[…]`, a `{…}` holding a `,` or `..`, or an
 *    extglob opener (`@(`, `!(`, `+(`; `?(` and `*(` already hold a glob character), or an unquoted
 *    `${…}` with a glob character past its name and operator (`${x:-.*}`: bash globs the result). `{}`
 *    (find, xargs), a word that is only `[`/`[[`/`]`/`]]` (test), `${x:?msg}`, `${a[@]}` and
 *    `$?`/`$*`/`$#` are not patterns;
 *  - any mention of a glob option (dotglob, GLOBIGNORE, extglob, nullglob, failglob, globstar,
 *    nocaseglob, zsh's globdots, `shopt`, `setopt`) or a zsh `(D)` qualifier: they make `*` reach dot
 *    folders such as ~/.freevibe.
 * Quoted text is left to the name rules (name-glob.ts), so regex arguments (`rg "import .* from"`) stay.
 * Each scan is one pass over the text.
 */
import type { Token, WordToken } from "./tokenize.js";

const TEST_WORDS = new Set(["[", "[[", "]", "]]"]);
/** Characters after `$` that make a special parameter (`$?`, `$*`, `$#`…), not a glob. */
const SPECIAL_PARAMETERS = new Set(["?", "*", "#", "@", "!", "$", "-", "0", "1", "2", "3", "4", "5", "6", "7", "8", "9"]);
/** A word ending in one of these right before a `(` opens an extglob group. */
const EXTGLOB_LEADS = new Set(["@", "!", "+", "?", "*"]);
const GLOB_OPTION = /(?<![A-Za-z0-9_])(?:dotglob|globignore|extglob|nullglob|failglob|globstar|nocaseglob|globdots|shopt|setopt)(?![A-Za-z0-9_])/iu;
/** zsh glob qualifiers with `D` (dot files): `*(D)`, `*(.D)`, `?(D/)`. */
const ZSH_DOT_QUALIFIER = /[*?\])]\([^()\s]{0,16}D/u;

/** The index of the `}` closing the `{` at `at` (nested braces counted), or the end of the text. */
function parameterEnd(raw: string, at: number): number {
  let depth = 1;
  for (let index = at + 1; index < raw.length; index += 1) {
    const char = raw.charAt(index);
    if (char === "\\") index += 1;
    else if (char === "{") depth += 1;
    else if (char === "}" && --depth === 0) return index;
  }
  return raw.length;
}

/** Where the scan goes on after the `$` at `at`: past `${…}` or a special parameter, else just past the `$`. */
function afterDollar(raw: string, at: number): number {
  const next = raw.charAt(at + 1);
  if (next === "{") return parameterEnd(raw, at + 1);
  return SPECIAL_PARAMETERS.has(next) ? at + 1 : at;
}

/** The name, subscript and operator a `${…}` body starts with (`x:-`, `#arr[@]`, `x%%`), which are not glob characters. */
const PARAMETER_HEAD = /^[#!]?(?:[A-Za-z0-9_]+|[@*#?$!-])(?:\[[^\]]*\])?(?::?[-=+?]|##?|%%?|\/\/?|\^\^?|,,?)?/u;
const GLOB_CHAR = /[*?[]/u;

/**
 * Does the unquoted `${…}` at `at` hold a glob character past its name and operator (`${x:-.*}`,
 * `${x%.*}`)? Bash globs the result of an unquoted expansion, so a default word can name a dot folder.
 */
function parameterHasGlob(raw: string, at: number, end: number): boolean {
  const body = raw.slice(at + 2, end);
  return GLOB_CHAR.test(body.slice(PARAMETER_HEAD.exec(body)?.[0].length ?? 0));
}

/** State of an unquoted `{…}` list while scanning: the first opener seen and whether a `,` or `..` followed it. */
interface BraceScan {
  readonly open: boolean;
  readonly separated: boolean;
}

function braceStep(scan: BraceScan, raw: string, at: number): BraceScan | "list" {
  const char = raw.charAt(at);
  if (char === "{") return { open: true, separated: scan.separated };
  if (!scan.open) return scan;
  if (char === "," || (char === "." && raw.charAt(at + 1) === ".")) return { open: true, separated: true };
  return char === "}" && scan.separated ? "list" : scan;
}

/** Does the word's source text hold an unquoted glob character or brace list (see the module comment)? */
export function wordHasPattern(raw: string): boolean {
  if (TEST_WORDS.has(raw)) return false;
  let quoted = false;
  let brace: BraceScan = { open: false, separated: false };
  for (let at = 0; at < raw.length; at += 1) {
    const char = raw.charAt(at);
    if (char === "\\") at += 1;
    else if (char === '"') quoted = !quoted;
    else if (char === "$") {
      const end = afterDollar(raw, at);
      if (!quoted && raw.charAt(at + 1) === "{" && parameterHasGlob(raw, at, end)) return true;
      at = end;
    }
    else if (quoted) continue;
    else if (char === "'") at = raw.indexOf("'", at + 1) < 0 ? raw.length : raw.indexOf("'", at + 1);
    else if (char === "*" || char === "?" || char === "[") return true;
    else {
      const next = braceStep(brace, raw, at);
      if (next === "list") return true;
      brace = next;
    }
  }
  return false;
}

/** A word that ends in an unquoted extglob lead right before a `(` (`@(a|b)`): the tokenizer cuts the word there. */
function opensExtglob(word: WordToken, next: Token | undefined): boolean {
  return next?.kind === "op" && next.op === "(" && next.start === word.end && EXTGLOB_LEADS.has(word.raw.slice(-1)) && !word.raw.endsWith("\\" + word.raw.slice(-1));
}

/** Any word of the command with an unquoted glob, brace list or extglob group. */
export function hasUnquotedPattern(tokens: readonly Token[]): boolean {
  return tokens.some((token, index) => token.kind === "word" && (wordHasPattern(token.raw) || opensExtglob(token, tokens[index + 1])));
}

/** Any mention of a glob option or a zsh dot-file qualifier, quoted or not. */
export function mentionsGlobOption(text: string): boolean {
  return GLOB_OPTION.test(text) || ZSH_DOT_QUALIFIER.test(text);
}
