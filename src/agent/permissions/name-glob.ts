/**
 * Pattern spellings of a protected name (S2-R1-02, PENDIENTE "S2 part 1, ~14:00": fail closed). A shell
 * word can name `.freevibe` or a moved FREEVIBE_HOME without spelling it: `fv*`, `fvd?ta`, `[f]vdata`,
 * `{fv,}data`, `${x}data`, `@(fv|x)data`, `$'\x66'vdata`. Each such word is read as a glob that may match
 * more than the shell would (fail closed):
 *  - `*` is any run, `?` and a whole `[…]` any one character;
 *  - a `{…}`, `(…)` or backtick group, a `$name`, `${…}`, `$(…)` and an unbalanced bracket are any run;
 *  - a closer with no opener (`x}data`, a word cut at a comma) makes everything before it any run;
 *  - inside `$'…'` every backslash escape is any one character.
 * Only words with a literal letter or digit count, or a `.` followed by an expansion (`.$x`, `.${x}`,
 * `.$(…)`, S2-R2-01): a bare `*`, `$X` or `.*` says nothing about a name, and `.*` is in most regex
 * arguments (`rg "import .* from"`). Unquoted globs and brace lists are red anyway (shell-patterns.ts);
 * brace lists are expanded before this check (braceExpandedWords), and the path check in moved-home.ts
 * resolves `../*` and `~/.*` against the home folders. Case and Unicode are folded
 * as foldName does. Matching is a linear-space wildcard match: no RegExp is built from command text.
 */

type Token = { readonly kind: "literal"; readonly char: string } | { readonly kind: "one" } | { readonly kind: "many" };

const ONE: Token = { kind: "one" };
const MANY: Token = { kind: "many" };
/** Characters a pattern word is made of: name characters plus glob, brace, group and expansion characters. */
const PATTERN_WORD = /[\p{L}\p{N}._\-*?[\]{}()$`!^]+/gu;
/** A word is a pattern only with one of these in it. */
const PATTERN_CHARS = /[*?[\]{}()$`]/u;
/** `$'…'` (ANSI-C quoting) and the escapes inside it. */
const ANSI_C_QUOTE = /\$'((?:[^'\\]|\\[\s\S])*)'/gu;
const ANSI_C_ESCAPE = /\\(?:x[0-9A-Fa-f]{1,2}|u[0-9A-Fa-f]{1,4}|U[0-9A-Fa-f]{1,8}|[0-7]{1,3}|c[\s\S]|[\s\S])/gu;
const DEFAULT_IGNORABLE = /\p{Default_Ignorable_Code_Point}/gu;
const VARIABLE_NAME = /^[A-Za-z0-9_]+|^[@*#?$!-]/u;
const GROUP_CLOSER: Readonly<Record<string, string>> = { "{": "}", "(": ")", "`": "`" };
const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;
/** A word that starts with `.` and holds an expansion (`.$x`, `.${x}`, `.$(…)`, a backtick): any dot name (S2-R2-01). */
const DOT_THEN_EXPANSION = /^\.(?:.*\$[A-Za-z_{(]|.*`)/su;
const WHITESPACE = /\s+/u;
/** Brace expansion stops here; past it the caller fails closed. */
export const MAX_BRACE_WORDS = 64;

/** foldName without its trailing-dot rule, which would change where a pattern's literal parts sit. */
const foldPattern = (text: string): string => text.normalize("NFKC").replace(DEFAULT_IGNORABLE, "").toUpperCase().toLowerCase().normalize("NFKC");

/** `$'\x66'vdata` → `?vdata`: an escape could be any character. */
const decodeAnsiC = (text: string): string => text.replace(ANSI_C_QUOTE, (_whole, body: string) => body.replace(ANSI_C_ESCAPE, "?"));

/** The end of a group opened at `at` (just past its closer), or the word's end when it is not closed. */
function groupEnd(word: string, at: number): number {
  const closer = GROUP_CLOSER[word.charAt(at)] ?? "";
  const end = word.indexOf(closer, at + 1);
  return end < 0 ? word.length : end + 1;
}

/** One step of the tokenizer: the tokens to add (or `reset` for a closer with no opener) and where to go on. */
function step(word: string, at: number, lastClose: number): { readonly add: readonly Token[]; readonly next: number; readonly reset?: true } {
  const char = word.charAt(at);
  if (char === "*") return { add: [MANY], next: at + 1 };
  if (char === "?") return { add: [ONE], next: at + 1 };
  if (char === "[") {
    // With no `]` left in the word, skip the search: one per `[` would be quadratic (S2-R2-04).
    const end = at < lastClose ? word.indexOf("]", at + 1) : -1;
    return end < 0 ? { add: [MANY], next: at + 1 } : { add: [ONE], next: end + 1 };
  }
  if (char === "]") return { add: [MANY], next: at + 1 };
  if (char in GROUP_CLOSER) return { add: [MANY], next: groupEnd(word, at) };
  if (char === "}" || char === ")") return { add: [MANY], next: at + 1, reset: true };
  if (char === "$") {
    const name = VARIABLE_NAME.exec(word.slice(at + 1))?.[0] ?? "";
    return { add: [MANY], next: at + 1 + name.length };
  }
  return { add: [{ kind: "literal", char }], next: at + 1 };
}

/** The word as glob tokens (runs of `many` collapsed). */
function tokensOf(word: string): readonly Token[] {
  let tokens: Token[] = [];
  const lastClose = word.lastIndexOf("]");
  for (let at = 0; at < word.length;) {
    const { add, next, reset } = step(word, at, lastClose);
    if (reset) tokens = [];
    for (const token of add) if (!(token.kind === "many" && tokens.at(-1)?.kind === "many")) tokens.push(token);
    at = next;
  }
  return tokens;
}

/** Wildcard match in O(tokens × name) time and O(1) extra space (greedy with backtracking to the last `many`). */
function matches(tokens: readonly Token[], name: string): boolean {
  let t = 0;
  let n = 0;
  let star = -1;
  let starAt = 0;
  while (n < name.length) {
    const token = tokens[t];
    if (token !== undefined && (token.kind === "one" || (token.kind === "literal" && token.char === name.charAt(n)))) {
      t += 1;
      n += 1;
    } else if (token?.kind === "many") {
      star = t;
      starAt = n;
      t += 1;
    } else if (star >= 0) {
      t = star + 1;
      starAt += 1;
      n = starAt;
    } else return false;
  }
  while (tokens[t]?.kind === "many") t += 1;
  return t === tokens.length;
}

/** A word with a glob, brace, group or expansion character, as folded tokens; undefined for a plain word. */
export function patternOf(word: string): readonly Token[] | undefined {
  const folded = foldPattern(decodeAnsiC(word));
  return PATTERN_CHARS.test(folded) ? tokensOf(folded) : undefined;
}

/**
 * Could this one path segment (no separators) expand to `name`? Both are folded. A leading `*`, `?` or
 * `[…]` may match a leading dot: dotglob and GLOBIGNORE allow it (S2-R2-02), and tools match their own way.
 */
export function segmentCouldBe(segment: string, name: string): boolean {
  const tokens = patternOf(segment);
  const folded = foldPattern(name);
  return tokens === undefined ? foldPattern(segment) === folded : matches(tokens, folded);
}

/**
 * Does any pattern word of `text` have a literal character and match one of `names` (folded with
 * foldName)? Plain words are left to the literal rules (classify.ts isProtectedPiece).
 */
export function namesByPattern(text: string, names: readonly string[]): boolean {
  for (const [word] of decodeAnsiC(text).matchAll(PATTERN_WORD)) {
    const tokens = patternOf(word);
    if (tokens === undefined || !(DOT_THEN_EXPANSION.test(word) || tokens.some((token) => token.kind === "literal" && LETTER_OR_DIGIT.test(token.char)))) continue;
    if (names.some((name) => matches(tokens, name))) return true;
  }
  return false;
}

/**
 * A `{a,b}` list of `word` (balanced, with a top-level comma): its bounds and its alternatives. One pass
 * with a stack of open braces (S2-R2-04: rescanning from every `{` was quadratic), so the list found is
 * the first to close; expanding lists in any order gives the same words.
 */
function firstBraceList(word: string): { readonly start: number; readonly end: number; readonly alternatives: readonly string[] } | undefined {
  const open: { readonly start: number; readonly commas: number[] }[] = [];
  for (let at = 0; at < word.length; at += 1) {
    const char = word.charAt(at);
    if (char === "{") open.push({ start: at, commas: [] });
    else if (char === ",") open.at(-1)?.commas.push(at);
    else if (char === "}") {
      const list = open.pop();
      if (list === undefined || list.commas.length === 0) continue;
      const cuts = [list.start, ...list.commas, at];
      return { start: list.start, end: at, alternatives: cuts.slice(1).map((cut, index) => word.slice((cuts[index] ?? list.start) + 1, cut)) };
    }
  }
  return undefined;
}

/**
 * The whitespace-separated words of `texts`, each brace list expanded (`.{freevibe,x}` → `.freevibe`, `.x`),
 * so the literal name rules see what the shell would; `undefined` when a word expands past MAX_BRACE_WORDS.
 */
export function braceExpandedWords(texts: readonly string[]): readonly string[] | undefined {
  const words: string[] = [];
  for (const word of texts.flatMap((text) => text.split(WHITESPACE))) {
    const expanded = word.includes("{") ? expandBraces(word) : [word];
    if (expanded === undefined) return undefined;
    words.push(...expanded);
  }
  return words;
}

/**
 * Bash brace expansion of one word (`{..,}/x` → `../x`, `/x`; nested lists too), so a path check sees
 * the folders a list hides. `undefined` past MAX_BRACE_WORDS words (the caller fails closed).
 */
export function expandBraces(word: string): readonly string[] | undefined {
  const done: string[] = [];
  const todo: string[] = [word];
  while (todo.length > 0) {
    const next = todo.pop() ?? "";
    const list = firstBraceList(next);
    if (list === undefined) done.push(next);
    else todo.push(...list.alternatives.map((alternative) => `${next.slice(0, list.start)}${alternative}${next.slice(list.end + 1)}`));
    if (done.length + todo.length > MAX_BRACE_WORDS) return undefined;
  }
  return done;
}
