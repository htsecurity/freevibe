/**
 * The bounded second pass of the apply review's hook sources (spec §15.9.2 `called-by-hook`, B1). The
 * walk (review-facts.ts) lists but never enters gitignored, dependency and copy-in-excluded folders; what
 * the project runs from inside them is still found here, by explicit lookups under one small entry cap:
 *  - `<folder>/package.json` of every such folder (npm opens only that spelling), as a workspace manifest;
 *  - every entry, at any depth, of a hook folder (a `.husky`-style name, `core.hooksPath`, a husky folder),
 *    also when the hook folder lies below the skipped one (`tools/` ignored, hooksPath `tools/hooks`);
 *  - the folders a root `workspaces` (array or `{ packages }`) or `pnpm-workspace.yaml` pattern can reach,
 *    only as deep as the pattern needs (segment by segment; anything but `*`, `?` and `**` over-matches).
 *    Patterns are read as @npmcli/map-workspaces reads them (patternSegments), carried through the
 *    listing's in-root links, and joined by the folders local directory dependencies name
 *    (review-local-deps.ts);
 *  - the whole of a copy-in-excluded folder (`dist`, `build`, `coverage`) that is not gitignored: git, and
 *    so lint-staged, sees what is in it. It gets what the walk's own listing cap left (the walk before B1
 *    entered these folders under that one cap).
 * `.git` and `node_modules` are left out (git's hooks are read on their own; dependencies are not the
 * project's); so are `.venv`, `__pycache__` and `.next` past their `package.json`. Links are listed, never
 * followed; one a workspace or dependency reach goes through is unreadable. A folder over the cap, one that can't be opened, or an
 * entry that can't be `lstat`ed is reported unreadable, which flags every change (fail closed). Reads run
 * one at a time: a spurious EMFILE would flag the whole project.
 */
import type { Stats } from "node:fs";
import { lstat, opendir } from "node:fs/promises";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import { YAML_AS_TOOLS } from "./yaml-as-tools.js";
import { foldName } from "../../fs/deny.js";
import type { EntryType, TreeEntry } from "./flags.js";
import { objectAt, parseObject } from "./flags-hooks.js";

/** Entries the second pass lists at most, across every skipped folder; past it the folder is unreadable. */
export const UNENTERED_MAX_ENTRIES = 2_000;
/** Folded names the walk skips that this pass leaves out too. */
export const NOT_RECHECKED: ReadonlySet<string> = new Set([".git", "node_modules"]);
/** Folders whose files run as hooks: husky's default, the `.githooks` convention, lefthook's source_dir defaults. */
export const HOOK_DIRS: ReadonlySet<string> = new Set([".husky", ".githooks", ".lefthook", ".lefthook-local"]);
/** A pattern segment with any other glob syntax (classes, braces, extglobs) matches every name. */
const OPAQUE_SEGMENT = /[[\]{}()!+@\\]/u;

export const typeOf = (info: { isFile(): boolean; isDirectory(): boolean; isSymbolicLink(): boolean }): EntryType =>
  info.isSymbolicLink() ? "symlink" : info.isDirectory() ? "directory" : info.isFile() ? "file" : "special";

export const foldedPath = (rel: string): string => rel.split("/").map(foldName).join("/");

const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);

/** Every item of an array of strings; undefined for anything else (absent is the caller's business). */
const stringList = (value: unknown): string[] | undefined =>
  Array.isArray(value) && value.every((item) => typeof item === "string") ? strings(value) : undefined;

/**
 * The `workspaces` patterns of a package.json text: an array, or yarn's `{ packages: [...] }`; none when
 * absent. Undefined for any other shape (a string, `packages` that isn't a list of strings): not modelled.
 */
export function manifestWorkspaces(text: string): string[] | undefined {
  const workspaces = parseObject(text)?.["workspaces"];
  if (workspaces === undefined) return [];
  if (Array.isArray(workspaces)) return stringList(workspaces);
  const packages = objectAt(workspaces)["packages"];
  return workspaces !== null && typeof workspaces === "object" && packages === undefined ? [] : stringList(packages);
}

/** The `packages` patterns of a pnpm-workspace.yaml text; undefined when it can't be parsed or they aren't a list of strings. */
export function pnpmWorkspaces(text: string): string[] | undefined {
  try {
    const parsed: unknown = parseYaml(text, YAML_AS_TOOLS);
    if (parsed === null || parsed === undefined) return [];
    if (typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
    const packages = objectAt(parsed)["packages"];
    return packages === undefined ? [] : stringList(packages);
  } catch {
    return undefined;
  }
}

/** What a pattern the segments can't model reaches: every folder (a brace or extglob may span a `/`). */
const EVERY_FOLDER: readonly string[] = ["**"];
const SPANNING_GLOB = /[{}()]/u;

/** Any glob syntax in one segment. */
const GLOB_SEGMENT = /[*?[\]{}()!+@]/u;

/**
 * The part of a pattern that leaves the root and comes back into it (`../<root name>/vendor/*`): the
 * segments below the root, EVERY_FOLDER when a glob could match the way back in, undefined when it stays out.
 */
function reentered(segments: readonly string[], realRoot: string | undefined): readonly string[] | undefined {
  const ups = segments.findIndex((segment) => segment !== "..");
  const up = ups < 0 ? segments.length : ups;
  const rootSegments = (realRoot ?? "").split(/[\\/]/u).filter((segment) => segment !== "").map(foldName);
  if (realRoot === undefined || up > rootSegments.length) return undefined;
  const back = segments.slice(up, up + up);
  if (back.some((segment) => GLOB_SEGMENT.test(segment))) return EVERY_FOLDER;
  const expected = rootSegments.slice(rootSegments.length - up);
  if (back.length < up || back.some((segment, index) => segment !== expected[index])) return undefined;
  const below = segments.slice(up + up);
  return below.length === 0 ? undefined : below;
}

/**
 * A pattern as folded segments, read as @npmcli/map-workspaces reads it: a run of leading `!` negates when
 * odd (dropped: it only removes) and is stripped when even; `\` is `/`; a leading `./` or `/` goes; `..`
 * folds lexically as glob does. A pattern that leaves the root counts when it comes back into it (given
 * the real root). Undefined for a negation, the root itself, or one that stays out of the root.
 */
export function patternSegments(pattern: string, realRoot?: string): readonly string[] | undefined {
  const bangs = /^!*/u.exec(pattern)?.[0].length ?? 0;
  if (bangs % 2 === 1) return undefined;
  const slashed = pattern.slice(bangs).replace(/\\/gu, "/").replace(/^\.?\/+/u, "");
  if (SPANNING_GLOB.test(slashed)) return EVERY_FOLDER;
  const normal = path.posix.normalize(slashed);
  const segments = normal.split("/").filter((segment) => segment !== "" && segment !== ".").map(foldName);
  if (segments[0] === "..") return reentered(segments, realRoot);
  return segments.length === 0 ? undefined : segments;
}

function segmentMatches(pattern: string, name: string): boolean {
  if (OPAQUE_SEGMENT.test(pattern)) return true;
  const source = [...pattern].map((char) => (char === "*" ? "[^/]*" : char === "?" ? "[^/]" : char.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"))).join("");
  return new RegExp(`^${source}$`, "u").test(name);
}

/** True when the folder (folded segments) is a match of the pattern or may hold one below it. */
export function patternReaches(pattern: readonly string[], folder: readonly string[]): boolean {
  for (const [index, name] of folder.entries()) {
    const part = pattern[index];
    if (part === undefined) return false;
    if (part.includes("**")) return true;
    if (!segmentMatches(part, name)) return false;
  }
  return true;
}

export interface UnenteredFolder {
  /** Real spelling, relative to the root. */
  readonly rel: string;
  /** Skipped only by its copy-in-excluded name, not gitignored: listed whole. */
  readonly whole: boolean;
}

export interface UnenteredPlan {
  /** Folders the walk listed but did not enter. */
  readonly folders: readonly UnenteredFolder[];
  /** Folded folders whose files run as hooks (`core.hooksPath`, husky folders). */
  readonly hookDirs: ReadonlySet<string>;
  /** Folded workspace patterns (patternSegments). */
  readonly workspaces: readonly (readonly string[])[];
  readonly maxEntries: number;
  /** Entries the whole folders may list at most, together. */
  readonly maxWholeEntries: number;
}

export interface UnenteredSources {
  readonly entries: readonly TreeEntry[];
  readonly unreadable: readonly string[];
}

const NOTHING: UnenteredSources = { entries: [], unreadable: [] };

/** Whether the second pass lists this folder (folded): a hook folder, on the way to one, or a workspace reach. */
function worthListing(plan: UnenteredPlan, folded: string): boolean {
  const segments = folded.split("/");
  if (segments.some((segment) => HOOK_DIRS.has(segment))) return true;
  for (const dir of plan.hookDirs) if (dir === folded || dir.startsWith(`${folded}/`) || folded.startsWith(`${dir}/`)) return true;
  return plan.workspaces.some((pattern) => patternReaches(pattern, segments));
}

const lstatOrError = (abs: string): Promise<Stats | NodeJS.ErrnoException> => lstat(abs).catch((error: NodeJS.ErrnoException) => error);
const isStats = (value: Stats | NodeJS.ErrnoException): value is Stats => !(value instanceof Error);
const ABSENT = new Set(["ENOENT", "ENOTDIR"]);

/** `<folder>/package.json` by one lstat: listed when present, unreadable when the lookup itself fails. */
async function manifestLookup(root: string, folder: string): Promise<UnenteredSources> {
  const rel = `${folder}/package.json`;
  const info = await lstatOrError(path.join(root, ...rel.split("/")));
  if (isStats(info)) return { entries: [{ path: rel, type: typeOf(info) }], unreadable: [] };
  return ABSENT.has(info.code ?? "") ? NOTHING : { entries: [], unreadable: [rel] };
}

interface Budget {
  left: number;
}

/** Lists `start` and the subfolders `descend` accepts, breadth first; undefined when a folder or entry can't be read or the cap is hit. */
async function listFolder(root: string, start: string, descend: (folded: string) => boolean, budget: Budget): Promise<TreeEntry[] | undefined> {
  const entries: TreeEntry[] = [];
  const queue = [start];
  for (let at = 0; at < queue.length; at += 1) {
    const folder = queue[at] ?? "";
    const dir = await opendir(path.join(root, ...folder.split("/"))).catch(() => undefined);
    if (dir === undefined) return undefined;
    try {
      for await (const child of dir) {
        budget.left -= 1;
        if (budget.left < 0) return undefined;
        const rel = `${folder}/${child.name}`;
        const info = await lstatOrError(path.join(root, ...rel.split("/")));
        if (!isStats(info)) return undefined;
        const type = typeOf(info);
        entries.push({ path: rel, type });
        if (type === "directory" && !NOT_RECHECKED.has(foldName(child.name)) && descend(foldedPath(rel))) queue.push(rel);
      }
    } catch {
      return undefined;
    }
  }
  return entries;
}

/**
 * Links the pass listed where a workspace or dependency reach goes through them: npm and pnpm follow
 * them, this pass never does, so what lies behind is unread (unreadable, fail closed).
 */
function reachedLinks(plan: UnenteredPlan, found: readonly TreeEntry[]): string[] {
  return found
    .filter((entry) => entry.type === "symlink" && plan.workspaces.some((pattern) => patternReaches(pattern, foldedPath(entry.path).split("/"))))
    .map((entry) => entry.path);
}

/** The hook and manifest entries inside the folders the walk skipped, and the ones it couldn't read. */
export async function unenteredSources(root: string, plan: UnenteredPlan): Promise<UnenteredSources> {
  const budget: Budget = { left: plan.maxEntries };
  const wholeBudget: Budget = { left: plan.maxWholeEntries };
  const worth = (folded: string): boolean => worthListing(plan, folded);
  const entries: TreeEntry[] = [];
  const unreadable: string[] = [];
  for (const { rel, whole } of plan.folders) {
    if (!whole && !worth(foldedPath(rel))) {
      const lookup = await manifestLookup(root, rel);
      entries.push(...lookup.entries);
      unreadable.push(...lookup.unreadable);
      continue;
    }
    const found = whole ? await listFolder(root, rel, () => true, wholeBudget) : await listFolder(root, rel, worth, budget);
    if (found === undefined) unreadable.push(rel);
    else {
      entries.push(...found);
      unreadable.push(...reachedLinks(plan, found));
    }
  }
  return { entries, unreadable };
}
