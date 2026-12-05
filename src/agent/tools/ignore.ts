/**
 * The `.gitignore` subset (spec §3, §4.1, §4.7; sandbox copy-in composes it per folder, §15.5).
 *
 * Supported: blank lines and `#` comments, `\#` and `\!` escapes, trailing spaces (unless escaped),
 * `!` negation, a trailing `/` for folders only, a leading or middle `/` anchoring the pattern to the
 * .gitignore's folder, `*`, `?`, `[...]` and `**`. As in git, the last matching rule wins, deeper
 * .gitignore files come after shallower ones, and nothing inside an ignored folder can be re-included.
 * Not read: `.git/info/exclude` and global excludes (no git process runs, A13.5).
 *
 * Patterns are compiled by glob.ts into linear-time matchers, never into a RegExp, so a hostile line
 * cannot stall the walk. A line longer than MAX_IGNORE_LINE_CHARS, or one glob.ts refuses (too many
 * wildcards, or a reversed range such as `[z-a]`, which git treats as matching nothing), is skipped.
 * The `*` / `**` items of all the .gitignore files that apply to one folder share a budget of
 * MAX_IGNORE_WILDCARDS: each entry is tested against every rule, and the looping items are what make a
 * test expensive, so a repository with thousands of star-heavy rules cannot stall list_files or grep.
 * Rules past the budget are skipped (their files are then listed). Rules skipped for length or budget
 * are counted in `IgnoreMatcher.skipped`, so callers can say so (list_files and grep add a note; the
 * sandbox copy-in must not treat such a matcher as complete).
 */
import { compilePathPattern, type PathPattern } from "./glob.js";

/** Longer .gitignore lines are skipped. */
export const MAX_IGNORE_LINE_CHARS = 1_024;
/** `*` / `**` items allowed across the .gitignore files that apply to one folder (module comment). */
export const MAX_IGNORE_WILDCARDS = 512;

export interface IgnoreRule {
  readonly negate: boolean;
  readonly dirOnly: boolean;
  /** Matched against the path relative to the .gitignore's folder; otherwise against the base name. */
  readonly anchored: boolean;
  readonly pattern: PathPattern;
}

export interface IgnoreMatcher {
  /** The folder holding the .gitignore, relative to the project root, `/`-separated; "" for the root. */
  readonly base: string;
  readonly rules: readonly IgnoreRule[];
  /** The `*` / `**` items its rules hold. */
  readonly wildcards: number;
  /**
   * Rules skipped for length or for the wildcard budget (1 for a file too large to read). Comments,
   * blank lines and patterns that can match nothing (`[z-a]`) are not counted.
   */
  readonly skipped: number;
}

/** Trailing spaces are dropped unless the last one is escaped with a backslash. */
function trimTrailingSpaces(line: string): string {
  let end = line.length;
  while (end > 0 && line[end - 1] === " " && line[end - 2] !== "\\") end -= 1;
  return line.slice(0, end);
}

function parseLine(raw: string): IgnoreRule | "too-long" | undefined {
  if (raw.length > MAX_IGNORE_LINE_CHARS) return "too-long";
  let line = trimTrailingSpaces(raw.replace(/\r$/, ""));
  if (line === "" || line.startsWith("#")) return undefined;
  const negate = line.startsWith("!");
  if (negate) line = line.slice(1);
  else if (line.startsWith("\\!") || line.startsWith("\\#")) line = line.slice(1);
  const dirOnly = line.endsWith("/") && !line.endsWith("\\/");
  if (dirOnly) line = line.replace(/\/+$/, "");
  if (line === "") return undefined;
  const anchored = line.includes("/");
  const pattern = line.replace(/^\/+/, "");
  if (pattern === "") return undefined;
  const compiled = compilePathPattern(pattern, { braces: false });
  return compiled.valid ? { negate, dirOnly, anchored, pattern: compiled } : undefined;
}

/**
 * Parses one .gitignore file found in folder `base` (relative to the root, "" for the root). Rules
 * whose `*` / `**` items would take the total past `budget` are skipped.
 */
export function parseIgnore(text: string, base: string, budget: number = MAX_IGNORE_WILDCARDS): IgnoreMatcher {
  const rules: IgnoreRule[] = [];
  let wildcards = 0;
  let skipped = 0;
  for (const line of text.split("\n")) {
    const rule = parseLine(line);
    if (rule === undefined) continue;
    if (rule === "too-long" || wildcards + rule.pattern.loops > budget) {
      skipped += 1;
      continue;
    }
    wildcards += rule.pattern.loops;
    rules.push(rule);
  }
  return { base: normalBase(base), rules, wildcards, skipped };
}

const normalBase = (base: string): string => base.replace(/^\/+|\/+$/g, "");

/** A .gitignore that could not be read because it is too large: no rules, one skip. */
export function unreadIgnore(base: string): IgnoreMatcher {
  return { base: normalBase(base), rules: [], wildcards: 0, skipped: 1 };
}

/** What is left of the wildcard budget after `matchers`. */
export const ignoreBudgetAfter = (matchers: readonly IgnoreMatcher[]): number =>
  Math.max(0, MAX_IGNORE_WILDCARDS - matchers.reduce((sum, matcher) => sum + matcher.wildcards, 0));

/** `rel` relative to `base`, or undefined when it is not inside it. */
function localTo(base: string, rel: string): string | undefined {
  if (base === "") return rel;
  return rel.startsWith(`${base}/`) ? rel.slice(base.length + 1) : undefined;
}

/**
 * The decision for this one path, without looking at its folders: walkers call it for each entry,
 * since they never enter an ignored folder anyway.
 */
export function ignoredEntry(matchers: readonly IgnoreMatcher[], rel: string, isDir: boolean): boolean {
  let ignored = false;
  for (const matcher of matchers) {
    const local = localTo(matcher.base, rel);
    if (local === undefined || local === "") continue;
    const name = local.slice(local.lastIndexOf("/") + 1);
    for (const rule of matcher.rules) {
      if (rule.dirOnly && !isDir) continue;
      if (rule.pattern.test(rule.anchored ? local : name)) ignored = !rule.negate;
    }
  }
  return ignored;
}

/** Is `rel` (a project-relative path) ignored, itself or through any of its folders? */
export function isIgnored(matchers: readonly IgnoreMatcher[], rel: string, isDir: boolean): boolean {
  const parts = rel.split("/").filter((part) => part.length > 0);
  for (let depth = 1; depth < parts.length; depth += 1) {
    if (ignoredEntry(matchers, parts.slice(0, depth).join("/"), true)) return true;
  }
  return ignoredEntry(matchers, parts.join("/"), isDir);
}
