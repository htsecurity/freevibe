/**
 * In-house glob matching (spec §3, §4.1, §4.7): `list_files` patterns, the `grep` include filter and
 * the `.gitignore` subset in ignore.ts. Paths are always `/`-separated and relative.
 *
 * - `*` matches anything but `/`; `?` one character but `/`;
 * - `**` as a whole segment matches zero or more folders (`src/**\/*.ts` matches `src/a.ts`);
 * - `[abc]`, `[a-z]`, `[!a]` / `[^a]` character classes (never `/`; a reversed range matches nothing,
 *   as in git);
 * - `{a,b}` alternatives (globs only, not .gitignore);
 * - `\x` matches `x` literally.
 *
 * No RegExp is built: patterns come from the model and from the repository's .gitignore files, and a
 * backtracking regex such as `*a*a*a*a*a*a*b` takes seconds per name on the main thread. A pattern is
 * compiled to a small NFA (Thompson construction) and run by keeping the set of live states, so one
 * match costs at most (characters × states). Patterns with more than MAX_GLOB_WILDCARDS `*`/`**` are
 * refused, which bounds the number of looping states that can be live at once.
 */

/** Most `*` and `**` items one pattern may hold (a refused pattern matches nothing). Only these loop. */
export const MAX_GLOB_WILDCARDS = 32;

export interface GlobSourceOptions {
  /** `{a,b}` alternatives. Off for .gitignore, where braces are literal. */
  readonly braces: boolean;
}

type CharTest = (char: string) => boolean;

type Item =
  /** `reversed`: a class with a range such as `z-a`, which matches nothing. */
  | { readonly kind: "test"; readonly test: CharTest; readonly reversed?: boolean }
  /** `*`: any run of characters but `/`. */
  | { readonly kind: "star" }
  /** `**` at the end of a segment that is the last one: anything, `/` included. */
  | { readonly kind: "any" }
  /** `**\/`: zero or more whole folders (empty, or any text ending in `/`). */
  | { readonly kind: "dirs" }
  | { readonly kind: "alt"; readonly options: readonly (readonly Item[])[] };

interface Parsed {
  readonly item: Item;
  /** Index of the last character the item used. */
  readonly end: number;
}

const notSlash: CharTest = (char) => char !== "/";
const literal = (expected: string): Item => ({ kind: "test", test: (char) => char === expected });

/* ───────────────────────── Parsing ───────────────────────── */

/** A `[...]` class starting at `start` (the `[`), or undefined when it is not closed (then `[` is literal). */
function classAt(chars: readonly string[], start: number): Parsed | undefined {
  let i = start + 1;
  const negate = chars[i] === "!" || chars[i] === "^";
  if (negate) i += 1;
  const members: Array<readonly [number, number]> = [];
  for (let first = true; i < chars.length; i += 1, first = false) {
    let char = chars[i] ?? "";
    if (char === "]" && !first) {
      const inClass = (point: number): boolean => members.some(([low, high]) => point >= low && point <= high);
      const reversed = members.some(([low, high]) => low > high);
      return { item: { kind: "test", test: (c) => c !== "/" && inClass(c.codePointAt(0) ?? -1) !== negate, reversed }, end: i };
    }
    if (char === "\\" && i + 1 < chars.length) char = chars[(i += 1)] ?? "";
    const low = char.codePointAt(0) ?? 0;
    const rangeEnd = chars[i + 2];
    if (chars[i + 1] === "-" && rangeEnd !== undefined && rangeEnd !== "]") {
      members.push([low, rangeEnd.codePointAt(0) ?? 0]); // reversed: low > high, matches nothing
      i += 2;
    } else members.push([low, low]);
  }
  return undefined;
}

/** `**` handling: a whole segment matches across folders; anywhere else it is a plain `*`. */
function starsAt(chars: readonly string[], i: number): Parsed {
  if (chars[i + 1] !== "*") return { item: { kind: "star" }, end: i };
  const segmentStart = i === 0 || chars[i - 1] === "/";
  const after = chars[i + 2];
  if (!segmentStart || (after !== undefined && after !== "/")) return { item: { kind: "star" }, end: i + 1 };
  return after === "/" ? { item: { kind: "dirs" }, end: i + 2 } : { item: { kind: "any" }, end: i + 1 };
}

function splitTopLevel(body: readonly string[]): string[][] {
  const parts: string[][] = [[]];
  let depth = 0;
  for (let i = 0; i < body.length; i += 1) {
    const char = body[i] ?? "";
    const current = parts[parts.length - 1] ?? [];
    if (char === "\\") {
      current.push(char, body[i + 1] ?? "");
      i += 1;
      continue;
    }
    if (char === "{") depth += 1;
    if (char === "}") depth -= 1;
    if (char === "," && depth === 0) parts.push([]);
    else current.push(char);
  }
  return parts;
}

function bracesAt(chars: readonly string[], start: number, options: GlobSourceOptions): Parsed | undefined {
  let depth = 0;
  for (let i = start; i < chars.length; i += 1) {
    if (chars[i] === "\\") i += 1;
    else if (chars[i] === "{") depth += 1;
    else if (chars[i] === "}" && --depth === 0) {
      const parts = splitTopLevel(chars.slice(start + 1, i));
      if (parts.length < 2) return undefined;
      return { item: { kind: "alt", options: parts.map((part) => parseItems(part, options)) }, end: i };
    }
  }
  return undefined;
}

function itemAt(chars: readonly string[], i: number, options: GlobSourceOptions): Parsed | undefined {
  const char = chars[i];
  if (char === "*") return starsAt(chars, i);
  if (char === "?") return { item: { kind: "test", test: notSlash }, end: i };
  if (char === "[") return classAt(chars, i);
  if (char === "{" && options.braces) return bracesAt(chars, i, options);
  return undefined;
}

/** Adjacent `*` (or `**\/`) items mean the same as one and would only add live states. */
function pushMerged(items: Item[], item: Item): void {
  const previous = items[items.length - 1];
  if (previous !== undefined && previous.kind === item.kind && (item.kind === "star" || item.kind === "dirs")) return;
  items.push(item);
}

function parseItems(chars: readonly string[], options: GlobSourceOptions): Item[] {
  const items: Item[] = [];
  for (let i = 0; i < chars.length; i += 1) {
    const parsed = itemAt(chars, i, options);
    if (parsed !== undefined) {
      pushMerged(items, parsed.item);
      i = parsed.end;
    } else if (chars[i] === "\\" && i + 1 < chars.length) {
      i += 1;
      items.push(literal(chars[i] ?? ""));
    } else items.push(literal(chars[i] ?? ""));
  }
  return items;
}

const hasReversedRange = (items: readonly Item[]): boolean =>
  items.some((item) => (item.kind === "alt" ? item.options.some(hasReversedRange) : item.kind === "test" && item.reversed === true));

/** Looping items (`*`, `**`); `?`, classes and literals each advance one character. */
const wildcardsIn = (items: readonly Item[]): number =>
  items.reduce((sum, item) => sum + (item.kind === "alt" ? item.options.reduce((inner, option) => inner + wildcardsIn(option), 0) : item.kind === "test" ? 0 : 1), 0);


/* ───────────────────────── NFA ───────────────────────── */

type Node =
  | { readonly kind: "char"; readonly test: CharTest; readonly next: number }
  | { readonly kind: "split"; readonly next: readonly number[] }
  | { readonly kind: "match" };

/** Builds the nodes for `items` back to front, so every node knows its continuation `next`. */
function emit(nodes: Node[], items: readonly Item[], next: number): number {
  let continuation = next;
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i];
    if (item !== undefined) continuation = emitItem(nodes, item, continuation);
  }
  return continuation;
}

/** A placeholder index, filled once the nodes that loop back to it exist. */
function reserve(nodes: Node[]): number {
  nodes.push({ kind: "match" });
  return nodes.length - 1;
}

function add(nodes: Node[], node: Node): number {
  nodes.push(node);
  return nodes.length - 1;
}

function emitItem(nodes: Node[], item: Item, next: number): number {
  switch (item.kind) {
    case "test":
      return add(nodes, { kind: "char", test: item.test, next });
    case "alt":
      return add(nodes, { kind: "split", next: item.options.map((option) => emit(nodes, option, next)) });
    case "star":
    case "any": {
      const loop = reserve(nodes);
      const step = add(nodes, { kind: "char", test: item.kind === "star" ? notSlash : () => true, next: loop });
      nodes[loop] = { kind: "split", next: [step, next] };
      return loop;
    }
    case "dirs": {
      // A: at a folder boundary (may stop); B: inside a folder name (must reach a `/` first).
      const atBoundary = reserve(nodes);
      const inside = reserve(nodes);
      const slash = add(nodes, { kind: "char", test: (char) => char === "/", next: atBoundary });
      const other = add(nodes, { kind: "char", test: notSlash, next: inside });
      nodes[atBoundary] = { kind: "split", next: [next, slash, other] };
      nodes[inside] = { kind: "split", next: [slash, other] };
      return atBoundary;
    }
  }
}

interface Nfa {
  readonly nodes: readonly Node[];
  readonly start: number;
}

/** The `char` and `match` nodes reachable from `from` through splits. */
function closure(nfa: Nfa, from: readonly number[], seen: Uint32Array, stamp: number): number[] {
  const out: number[] = [];
  const stack = [...from];
  for (let index = stack.pop(); index !== undefined; index = stack.pop()) {
    if (seen[index] === stamp) continue;
    seen[index] = stamp;
    const node = nfa.nodes[index];
    if (node?.kind === "split") stack.push(...node.next);
    else out.push(index);
  }
  return out;
}

function runNfa(nfa: Nfa, text: string): boolean {
  const seen = new Uint32Array(nfa.nodes.length);
  let stamp = 1;
  let live = closure(nfa, [nfa.start], seen, stamp);
  for (const char of text) {
    const next: number[] = [];
    for (const index of live) {
      const node = nfa.nodes[index];
      if (node?.kind === "char" && node.test(char)) next.push(node.next);
    }
    if (next.length === 0) return false;
    live = closure(nfa, next, seen, (stamp += 1));
  }
  return live.some((index) => nfa.nodes[index]?.kind === "match");
}

/* ───────────────────────── Public API ───────────────────────── */

/** A compiled pattern tested against one string (a path, or a base name). */
export interface PathPattern {
  test(text: string): boolean;
  /**
   * False when the pattern was refused (too many wildcards) or holds a reversed range (`[z-a]`): it then
   * matches nothing, which is what git does with such a .gitignore line.
   */
  readonly valid: boolean;
  /** How many `*` / `**` items it holds (ignore.ts budgets them across .gitignore files). */
  readonly loops: number;
}

/** Compiles one glob, anchored at both ends. Never throws. */
export function compilePathPattern(pattern: string, options: GlobSourceOptions): PathPattern {
  const items = parseItems(Array.from(pattern), options);
  const loops = wildcardsIn(items);
  if (loops > MAX_GLOB_WILDCARDS || hasReversedRange(items)) return { test: () => false, valid: false, loops };
  const nodes: Node[] = [{ kind: "match" }];
  const nfa: Nfa = { nodes, start: emit(nodes, items, 0) };
  return { test: (text) => runNfa(nfa, text), valid: true, loops };
}

export interface GlobMatcher {
  /** Tests a `/`-separated relative path. */
  matches(relPath: string): boolean;
  /** False when the pattern was refused (module comment). */
  readonly valid: boolean;
}

/** One line for the model about a refused pattern. */
export const invalidPatternMessage = (pattern: string): string =>
  `Invalid pattern ${pattern}: check that each [a-z] range goes upwards, and use at most ${MAX_GLOB_WILDCARDS} * or ** wildcards.`;

/**
 * A glob for `list_files` and the `grep` include filter. A pattern with no `/` matches the base name
 * at any depth (`*.css`); one with a `/` matches the whole path relative to the searched folder.
 */
export function compileGlob(pattern: string): GlobMatcher {
  const trimmed = pattern.trim().replace(/^\.\//, "").replace(/^\/+/, "");
  const byName = !trimmed.includes("/");
  const compiled = compilePathPattern(trimmed, { braces: true });
  return {
    valid: compiled.valid,
    matches: (relPath) => compiled.test(byName ? relPath.slice(relPath.lastIndexOf("/") + 1) : relPath),
  };
}
