/**
 * The real project's facts the sandbox apply review needs (web spec §7.5 step 2): the listing of the
 * realpath'd root read without following a link (folders and empty ones included), the ignore matcher
 * from the project's current `.gitignore` files, the files the `called-by-hook` table reads
 * (RealProjectFiles, review-hook-sources.ts), and the real target of a path from an `lstat` walk down
 * from the root. Every read goes through the no-follow tree read; review-git.ts also reads, no-follow,
 * the repository's files that live outside the root (a gitdir, a common dir, an outside hooks folder).
 *
 * The walk goes folder by folder like git and copy-in (copy-in.ts readFolderIgnore): it reads a folder's
 * `.gitignore` (any folded spelling, a link skipped as git skips it) before deciding its children, with
 * the wildcard budget its own ancestor chain left, and lists but never enters a folder that is ignored,
 * a dependency or git folder, or one copy-in skips by name (changes under those are blocked by name or
 * as `ignored`). So a big gitignored build folder costs one entry, and a `.gitignore` git never reads
 * (inside an ignored folder) is never read here either. The hook sources inside those folders (their
 * `package.json`, hook folders, workspace-pattern folders, tracked copy-in-excluded folders) get a bounded second pass instead
 * (review-unentered.ts); what it can't read flags every change.
 *
 * `complete` is false when a fact may be missing: the listing reached its cap or the ignore-check
 * budget, a folder could not be opened, an entry could not be `lstat`ed, or a `.gitignore` (or the
 * repository's `info/exclude` / `core.excludesFile`, review-git.ts) could not be read or applied in full.
 * The review then blocks every change (`review-incomplete`, fail closed). A leading BOM is skipped in
 * every ignore text, as git does.
 */
import { lstat, opendir, readlink, realpath } from "node:fs/promises";
import path from "node:path";
import { TREE_SKIP_DIRS } from "../../../lib/tree-skip.js";
import { foldName } from "../../fs/deny.js";
import { ignoreBudgetAfter, ignoredEntry, isIgnored, parseIgnore, type IgnoreMatcher } from "../../tools/ignore.js";
import { IGNORE_MAX_BYTES } from "../../tools/list-files.js";
import { readTreeFileNoFollow } from "../copy-read.js";
import type { LinkTarget, RealProjectFiles, RealTarget, TreeEntry } from "./flags.js";
import { MISSING_TARGET } from "./flags.js";
import { COPY_IN_EXCLUDED } from "./flags-rules.js";
import { gitFacts, inRoot, type GitFacts } from "./review-git.js";
import { hookSources, typeOf } from "./review-hook-sources.js";
import { NOT_RECHECKED, type UnenteredFolder } from "./review-unentered.js";

/** Listing cap, copy-in's MAX_SCANNED_ENTRIES: any tree copy-in accepted fits. Past it the review blocks everything. */
export const REVIEW_LISTING_MAX_ENTRIES = 200_000;
/** Entry × ignore-rule tests, copy-in's MAX_IGNORE_CHECKS. */
const MAX_IGNORE_CHECKS = 5_000_000;

export interface RealProjectFacts {
  readonly listing: readonly TreeEntry[];
  readonly isIgnored: (relPath: string) => boolean;
  readonly files: RealProjectFiles;
  /** Every fact was gathered; false blocks every change (module comment). */
  readonly complete: boolean;
}

export interface RealFactsOptions {
  /** Test seam: the listing cap (default REVIEW_LISTING_MAX_ENTRIES). */
  readonly maxEntries?: number;
  /** Test seam: the hook sources' second-pass cap (review-unentered.ts UNENTERED_MAX_ENTRIES). */
  readonly maxUnenteredEntries?: number;
}

const isNeverEntered = (name: string): boolean => TREE_SKIP_DIRS.has(foldName(name)) || COPY_IN_EXCLUDED.has(foldName(name));
const childOf = (rel: string, name: string): string => (rel === "" ? name : `${rel}/${name}`);
const depthOf = (base: string): number => (base === "" ? 0 : base.split("/").length);

interface Folder {
  readonly rel: string;
  /** The ignore rules of its ancestors (copy-in's `inherited`). */
  readonly chain: readonly IgnoreMatcher[];
}

/** The walk's own accumulators (local to one realProjectFacts call). */
interface Walk {
  readonly root: string;
  readonly max: number;
  readonly listing: TreeEntry[];
  readonly matchers: IgnoreMatcher[];
  /** Folders listed but not entered (but `.git` and `node_modules`): the hook sources read them again, bounded. */
  readonly unentered: UnenteredFolder[];
  ignoreChecks: number;
}

/** The folder's entry names, or undefined when it can't be read or the cap is reached (incomplete). */
async function namesOf(walk: Walk, rel: string): Promise<string[] | undefined> {
  const dir = await opendir(rel === "" ? walk.root : path.join(walk.root, rel)).catch(() => undefined);
  if (dir === undefined) return undefined;
  const names: string[] = [];
  try {
    for await (const entry of dir) {
      if (walk.listing.length + names.length >= walk.max) return undefined;
      names.push(entry.name);
    }
  } catch {
    return undefined;
  }
  return names.sort();
}

/** A `.gitignore` text as git reads it: a leading UTF-8 BOM is skipped (git's dir.c does too). */
export const ignoreText = (bytes: Buffer): string => bytes.toString("utf8").replace(/^\uFEFF/u, "");

/** The repository's exclude rules (info/exclude, core.excludesFile), rooted at the project; undefined when one can't be applied in full. */
function excludeMatchers(git: GitFacts): readonly IgnoreMatcher[] | undefined {
  if (!git.excludesComplete) return undefined;
  const matchers = git.excludes.map((text) => parseIgnore(text.replace(/^\uFEFF/u, ""), ""));
  return matchers.some((matcher) => matcher.skipped > 0) ? undefined : matchers;
}

/**
 * The folder's own rules on top of its chain; undefined when one of its `.gitignore` files (every folded
 * spelling counts) can't be read or applied in full. A linked or folder `.gitignore` is skipped, as git does.
 */
async function folderRules(walk: Walk, folder: Folder, names: readonly string[]): Promise<readonly IgnoreMatcher[] | undefined> {
  let chain = folder.chain;
  for (const name of names.filter((candidate) => foldName(candidate) === ".gitignore")) {
    const rel = childOf(folder.rel, name);
    const info = await lstat(path.join(walk.root, rel)).catch(() => undefined);
    if (info === undefined) return undefined;
    if (info.isSymbolicLink() || info.isDirectory()) continue;
    const bytes = info.isFile() ? await readTreeFileNoFollow(walk.root, rel, { maxBytes: IGNORE_MAX_BYTES }) : undefined;
    if (bytes === undefined) return undefined;
    const matcher = parseIgnore(ignoreText(bytes), folder.rel, ignoreBudgetAfter(chain));
    if (matcher.skipped > 0) return undefined;
    walk.matchers.push(matcher);
    chain = [...chain, matcher];
  }
  return chain;
}

/** Lists one folder; returns the subfolders to enter, or undefined when a fact is missing. */
async function visit(walk: Walk, folder: Folder): Promise<Folder[] | undefined> {
  const names = await namesOf(walk, folder.rel);
  if (names === undefined) return undefined;
  const chain = await folderRules(walk, folder, names);
  if (chain === undefined) return undefined;
  const rules = chain.reduce((count, matcher) => count + matcher.rules.length, 0);
  const next: Folder[] = [];
  for (const name of names) {
    walk.ignoreChecks += rules;
    if (walk.ignoreChecks > MAX_IGNORE_CHECKS) return undefined;
    const rel = childOf(folder.rel, name);
    const info = await lstat(path.join(walk.root, rel)).catch(() => undefined);
    if (info === undefined) return undefined;
    const type = typeOf(info);
    walk.listing.push({ path: rel, type });
    if (type !== "directory") continue;
    const ignored = ignoredEntry(chain, rel, true);
    if (!isNeverEntered(name) && !ignored) next.push({ rel, chain });
    else if (!NOT_RECHECKED.has(foldName(name))) walk.unentered.push({ rel, whole: !ignored && !TREE_SKIP_DIRS.has(foldName(name)) });
  }
  return next;
}

/** Breadth first, like copy-in; false as soon as a fact is missing (the rest no longer matters). */
async function walkTree(walk: Walk): Promise<boolean> {
  const queue: Folder[] = [{ rel: "", chain: [] }];
  for (let at = 0; at < queue.length; at += 1) {
    const folder = queue[at];
    if (folder === undefined) break;
    const next = await visit(walk, folder);
    if (next === undefined) return false;
    queue.push(...next);
  }
  return true;
}

/** Reads the realpath'd project root: listing, ignore rules, the hook table's files, completeness. */
export async function realProjectFacts(realRoot: string, options: RealFactsOptions = {}): Promise<RealProjectFacts> {
  const walk: Walk = { root: realRoot, max: options.maxEntries ?? REVIEW_LISTING_MAX_ENTRIES, listing: [], matchers: [], unentered: [], ignoreChecks: 0 };
  const walked = await walkTree(walk);
  const listing: readonly TreeEntry[] = [...walk.listing];
  const git = await gitFacts(realRoot);
  const excludes = excludeMatchers(git);
  // Ancestors first: deeper .gitignore files come after shallower ones (the last matching rule wins).
  const matchers = [...walk.matchers].sort((a, b) => depthOf(a.base) - depthOf(b.base));
  // The repository's excludes are a separate source: a path either one ignores is ignored (over-matches).
  const excluded = (rel: string): boolean => (excludes ?? []).some((matcher) => isIgnored([matcher], rel, false));
  const sources = await hookSources(realRoot, listing, {
    git,
    unentered: [...walk.unentered],
    maxWholeEntries: Math.max(0, walk.max - walk.listing.length),
    ...(options.maxUnenteredEntries !== undefined ? { maxUnenteredEntries: options.maxUnenteredEntries } : {}),
  });
  return {
    listing,
    isIgnored: (rel) => isIgnored(matchers, rel, false) || excluded(rel),
    files: {
      ...sources,
      root: realRoot,
      links: await linkTargets(realRoot, listing),
      files: listing.filter((entry) => entry.type === "file").map((entry) => entry.path),
    },
    complete: walked && excludes !== undefined,
  };
}

/**
 * Where each in-root link of the listing leads, relative to the root: its real path, or for a dangling
 * one where its text points (the copy could create it there); undefined when that is outside the root or
 * can't be told (the hook table then treats a path through it as unmodelled).
 */
async function linkTargets(realRoot: string, listing: readonly TreeEntry[]): Promise<readonly LinkTarget[]> {
  const links: LinkTarget[] = [];
  // One at a time, as the rest of the review's reads.
  for (const entry of listing.filter((item) => item.type === "symlink")) {
    const abs = path.join(realRoot, ...entry.path.split("/"));
    const real = await realpath(abs).catch(async (error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") return undefined;
      const named = await readlink(abs).catch(() => undefined);
      return named === undefined ? undefined : path.resolve(path.dirname(abs), named);
    });
    const target = real === undefined ? undefined : inRoot(realRoot, real);
    links.push({ path: entry.path, target });
  }
  return links;
}

/** The real target of `rel` from an lstat walk down from the root; `linkInPath` when any component, the last included, is a link. */
export async function realTargetOf(realRoot: string, rel: string): Promise<RealTarget> {
  const parts = rel.split("/").filter((part) => part !== "");
  let current = realRoot;
  for (const [index, part] of parts.entries()) {
    current = path.join(current, part);
    const info = await lstat(current).catch(() => undefined);
    if (info === undefined) return MISSING_TARGET;
    const last = index === parts.length - 1;
    // A link on the way: what lies behind it is not the project's, and nothing is followed.
    if (info.isSymbolicLink()) return { type: last ? "symlink" : "missing", mode: info.mode, nlink: info.nlink, size: info.size, linkInPath: true };
    if (last) return { type: typeOf(info), mode: info.mode, nlink: info.nlink, size: info.size, linkInPath: false };
    // A file where a folder should be: nothing can be written below it.
    if (!info.isDirectory()) return MISSING_TARGET;
  }
  return MISSING_TARGET;
}
