/**
 * Where the real project keeps what runs on its own at install or commit time (spec §15.9.2
 * `called-by-hook`), for review-facts.ts. Names are compared folded (a case-insensitive volume opens
 * `.LintStagedRC.json` for `.lintstagedrc.json`), at any depth:
 *  - lint-staged configs anywhere (lint-staged finds them through `git ls-files ':(glob)**\/<name>'`), husky 4
 *    rc files (`.huskyrc*`, `husky.config.*`), simple-git-hooks, pre-commit and lefthook configs
 *    (`[.]lefthook[-local].{yml,yaml,toml,json,jsonc}`, also under `.config/`), every `*.prisma` schema, the
 *    host-run configs that name project code (`.pnpmfile.*`, `.npmrc`, `.yarnrc*`, `bunfig.toml`, `.envrc`,
 *    `.vscode/tasks.json`), and every `package.json` / `package.ya?ml`;
 *  - every file below `.husky`, `.githooks`, `.lefthook` or `.lefthook-local`, a husky folder found by
 *    its `_/h` (v9) or `_/husky.sh` (v8) marker, the folder git's `core.hooksPath` names, lefthook's
 *    `source_dir` / `source_dir_local` (review-lefthook.ts), and `.git/hooks`; lefthook's `rc` file.
 * Each is read by its format (review-hook-commands.ts); a file found by its place is a shell script unless
 * its `#!` names another interpreter (code: unmodelled), husky's own `_` runner and a git hook that
 * lefthook, pre-commit or husky 4 generated (they run what the configs read here say) are runners.
 * A hook source that is a link is read when it names a file inside the root (read no-follow from the
 * root, as any other); otherwise, and for any source that exists but can't be read, it is reported as
 * unreadable so the classifier flags every change (fail closed).
 * Folders the walk lists but never enters (gitignored, dependency, copy-in-excluded) get a bounded second
 * pass (review-unentered.ts): their `package.json`, hook folders, workspace-pattern folders, the folders
 * `file:` / `link:` / `portal:` dependencies name (review-local-deps.ts) and tracked `dist` / `build` /
 * `coverage` folders are read, or reported unreadable. Ancestor workspace roots come from
 * review-ancestors.ts, git's own sources (the repository, its config, `core.hooksPath`, its hooks) from
 * review-git.ts.
 * Real texts are read without a leading UTF-8 BOM (npm and git skip it). Unreadable too, because what they
 * run is not modelled: any `package.json` that is not a JSON object, a `package.yaml`, `package.yml` or
 * `package.json5` (pnpm's other manifest formats), a lefthook config with `extends` or `remotes` (read from
 * the parsed config); the command model (review-command-model.ts) adds what a command can't name for sure.
 * Round 5 (S9R2): every `*.gyp` / `*.gypi`, `pnpm-workspace.yaml` and mise config is a hook source too;
 * the files of a task runner (`Makefile` / `*.mk`, `justfile`, `Taskfile.yml`, `deno.json(c)`, nx
 * `project.json` / `nx.json` / `workspace.json`) are read with the programs that run them (`runBy`), so the
 * hook table reads them only when a hook command names that program. A `.git` entry below the root (a
 * nested clone or a submodule's worktree) is unreadable: its hooks and config run from a folder the
 * review does not model (review-git.ts adds a non-empty `.git/modules`).
 * Residuals: git config set globally or at system level; a hook config deeper than its `package.json`
 * inside a tracked `.venv`, `__pycache__` or `.next` (never entered, before B1 either); what a hook-run
 * script loads from outside its own folder, or a root-level one loads at all, and what tools a hook runs
 * load on their own (test runners run the tests, eslint and prettier load their configs and plugins):
 * ordinary project code the user runs anyway (T20).
 */
import { lstat, readlink } from "node:fs/promises";
import path from "node:path";
import { foldName } from "../../fs/deny.js";
import type { HookFile, TreeEntry } from "./flags.js";
import { parseObject } from "./flags-hooks.js";
import { ancestorManifests } from "./review-ancestors.js";
import { isGenerated, isHusky4Runner, preCommitConfigOf } from "./review-generated-hooks.js";
import { gitFacts, readRealText, type GitFacts } from "./review-git.js";
import { isMakeFile, isMiseConfig } from "./review-hook-readers.js";
import { placedKind, type HookTextKind } from "./review-hook-commands.js";
import { LEFTHOOK_CONFIG, lefthookSettings } from "./review-lefthook.js";
import { patternsThroughLinks, unenteredWithDependencies } from "./review-local-deps.js";
import {
  foldedPath,
  HOOK_DIRS,
  manifestWorkspaces,
  patternSegments,
  pnpmWorkspaces,
  UNENTERED_MAX_ENTRIES,
  type UnenteredFolder,
  type UnenteredSources,
} from "./review-unentered.js";

export { typeOf } from "./review-unentered.js";
export { REAL_TEXT_MAX_BYTES, readRealText } from "./review-git.js";


/**
 * Hook configs by folded name: lint-staged, husky 4 (`.huskyrc*`, `husky.config.*`), simple-git-hooks,
 * pre-commit, lefthook, pnpm's other manifests, and the host-run configs that name project code
 * (`.pnpmfile.*`, `.npmrc`, `.yarnrc*`, `bunfig.toml`, `.envrc`, any `*.prisma` schema).
 */
const HOOK_CONFIG =
  /^(\.lintstagedrc(\..*)?|lint-staged\.config\..*|\.huskyrc(\..*)?|husky\.config\..*|package\.ya?ml|\.?simple-git-hooks\..*|\.pre-commit-config\.ya?ml|\.?lefthook(-local)?\.(ya?ml|toml|jsonc?)|\.pnpmfile\.[cm]?js|\.npmrc|\.yarnrc(\.yml)?|bunfig\.toml|\.envrc|.*\.prisma|.*\.gypi?|pnpm-workspace\.yaml)$/u;
const HUSKY_MARKERS: ReadonlySet<string> = new Set(["h", "husky.sh"]);
/** pnpm's other manifest formats: what they install and run is not modelled. */
const OTHER_MANIFEST = /^package\.(ya?ml|json5)$/u;
/**
 * Hooks a hook manager generated into the git folder: they run what the manager's config says (read on its
 * own), so they are runners. Only for files under the git folder, which no apply ever writes.
 */
/** Task runners' files by folded path, with the programs that run them (module comment). */
const RUNNER_SOURCES: readonly (readonly [(folded: string) => boolean, readonly string[]])[] = [
  [isMakeFile, ["make", "gmake"]],
  [(folded) => /(?:^|\/)(?:\.?justfile|[^/]*\.just)$/u.test(folded), ["just"]],
  [(folded) => /(?:^|\/)taskfile(?:\.dist)?\.ya?ml$/u.test(folded), ["task", "go-task"]],
  [(folded) => /(?:^|\/)deno\.jsonc?$/u.test(folded), ["deno"]],
  [(folded) => /(?:^|\/)(?:project|nx|workspace)\.json$/u.test(folded), ["nx"]],
];

/** The programs that run a task runner's file; undefined for any other file. */
export function runnersOf(rel: string): readonly string[] | undefined {
  const folded = foldedPath(rel);
  return RUNNER_SOURCES.find(([test]) => test(folded))?.[1];
}

export type SourceKind = "package" | "hook";

const ABSENT = new Set(["ENOENT", "ENOTDIR"]);

const parentOf = (rel: string): string => (rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "");
const baseOf = (rel: string): string => rel.slice(rel.lastIndexOf("/") + 1);

/** What the hook table reads this file as, given the extra hook folders (folded). */
function sourceKind(rel: string, hookDirs: ReadonlySet<string>): SourceKind | undefined {
  const segments = foldedPath(rel).split("/");
  const name = segments[segments.length - 1] ?? "";
  const folders = segments.slice(0, -1);
  if (name === "package.json") return "package";
  if (HOOK_CONFIG.test(name) || folders.some((segment) => HOOK_DIRS.has(segment))) return "hook";
  if (isMiseConfig(segments.join("/")) || runnersOf(rel) !== undefined) return "hook";
  if (segments.slice(-2).join("/") === ".vscode/tasks.json") return "hook";
  return folders.length > 0 && hookDirs.has(folders.join("/")) ? "hook" : undefined;
}

/** Folded husky folders, found by their `_/h` (v9) or `_/husky.sh` (v8) marker. */
function huskyDirs(entries: readonly TreeEntry[]): string[] {
  return entries.flatMap((entry) => {
    const segments = foldedPath(entry.path).split("/");
    const marker = segments[segments.length - 1] ?? "";
    return segments.length >= 2 && segments[segments.length - 2] === "_" && HUSKY_MARKERS.has(marker) ? [segments.slice(0, -2).join("/")] : [];
  });
}

/** A hook folder that is itself a link or not a folder: what runs from it can't be read. */
function linkedHookFolders(listing: readonly TreeEntry[], dirs: ReadonlySet<string>): string[] {
  return listing
    .filter((entry) => entry.type !== "directory" && (dirs.has(foldedPath(entry.path)) || HOOK_DIRS.has(foldName(baseOf(entry.path)))))
    .map((entry) => entry.path);
}

/** The in-root file a linked hook source names (the tool follows the link), read no-follow; undefined otherwise. */
async function linkedText(root: string, rel: string): Promise<{ readonly target: string; readonly text: string } | undefined> {
  const named = await readlink(path.join(root, ...rel.split("/"))).catch(() => undefined);
  if (named === undefined || path.isAbsolute(named)) return undefined;
  const target = path.posix.normalize(path.posix.join(parentOf(rel), named.split(path.sep).join("/")));
  if (target === "." || target === ".." || target.startsWith("../")) return undefined;
  const text = await readRealText(root, target);
  return text === undefined ? undefined : { target, text };
}

/** Sources the review reads but whose effect it doesn't model (module comment): unreadable. */
function unmodelledSources(entries: readonly TreeEntry[]): string[] {
  return entries.filter((entry) => entry.type !== "directory" && OTHER_MANIFEST.test(foldName(baseOf(entry.path)))).map((entry) => entry.path);
}

/** `.git` entries below the root (nested clones, submodule worktrees): their hooks and config aren't modelled. */
const nestedRepos = (entries: readonly TreeEntry[]): string[] =>
  entries.filter((entry) => entry.path.includes("/") && foldName(baseOf(entry.path)) === ".git").map((entry) => entry.path);

/** A hook file, with the programs that run it when it is a task runner's file. */
function hookFile(rel: string, text: string): HookFile {
  const runBy = runnersOf(rel);
  return runBy === undefined ? { path: rel, text } : { path: rel, text, runBy };
}

/** How a hook file found by its place is read: husky's own `_` runner, a manager-generated git hook, or a script. */
function placedFileKind(rel: string, text: string, dirs: ReadonlySet<string>, huskyRunners: readonly string[]): HookTextKind | undefined {
  const folded = foldedPath(rel);
  const inGit = folded.startsWith(".git/") || rel.startsWith("../");
  if (huskyRunners.some((dir) => folded.startsWith(`${dir}/`))) return "runner";
  if (inGit && isHusky4Runner(folded, text)) return "runner";
  if (inGit && isGenerated(text)) return "generated";
  const folders = folded.split("/").slice(0, -1);
  const placed = folders.some((segment) => HOOK_DIRS.has(segment)) || folders.some((_segment, index) => dirs.has(folders.slice(0, index + 1).join("/")));
  return placed || inGit ? placedKind(text) : undefined;
}

export interface HookSources {
  readonly packageJson: string | null;
  readonly workspaceManifests: readonly HookFile[];
  /** `package.json` of ancestor workspace roots that reach the project (review-ancestors.ts). */
  readonly ancestorManifests: readonly HookFile[];
  readonly hookFiles: readonly HookFile[];
  /** Folded folders whose files run as hooks by their place (`core.hooksPath`, husky folders): an added file there runs too. */
  readonly hookFolders: readonly string[];
  readonly unreadableHookFiles: readonly string[];
}

interface Read {
  readonly rel: string;
  readonly kind: SourceKind;
  readonly text: string | undefined;
  /** For a followed link: the in-project file it names. */
  readonly alias: string | undefined;
}

async function readSource(root: string, entry: TreeEntry, kind: SourceKind): Promise<Read> {
  if (entry.type === "file") return { rel: entry.path, kind, text: await readRealText(root, entry.path), alias: undefined };
  const linked = entry.type === "symlink" ? await linkedText(root, entry.path) : undefined;
  return { rel: entry.path, kind, text: linked?.text, alias: linked?.target };
}

type Reader = (entry: TreeEntry, kind: SourceKind) => Promise<Read>;

/** readSource, each entry read once: the second pass reads the manifests the hook table reads again. */
function cachedReader(root: string): Reader {
  const cache = new Map<string, Promise<Read>>();
  return async (entry, kind) => {
    const key = `${entry.type}\0${entry.path}`;
    const read = cache.get(key) ?? readSource(root, entry, kind);
    cache.set(key, read);
    return { ...(await read), kind };
  };
}

interface Workspaces {
  readonly patterns: readonly (readonly string[])[];
  readonly unreadable: readonly string[];
}

/** The root's workspace patterns (every root `package.json` spelling, `pnpm-workspace.yaml`); an unparseable yaml is unreadable. */
async function workspacePatterns(realRoot: string, listing: readonly TreeEntry[], read: Reader): Promise<Workspaces> {
  const rootFiles = listing.filter((entry) => !entry.path.includes("/") && entry.type !== "directory");
  const named = (name: string): TreeEntry[] => rootFiles.filter((entry) => foldName(entry.path) === name);
  const manifests = await Promise.all(named("package.json").map((entry) => read(entry, "package")));
  const pnpm = await Promise.all(named("pnpm-workspace.yaml").map((entry) => read(entry, "hook")));
  const pnpmLists = pnpm.map((read) => ({ rel: read.rel, list: read.text === undefined ? undefined : pnpmWorkspaces(read.text) }));
  const manifestLists = manifests.map((read) => ({ rel: read.rel, list: read.text === undefined ? [] : manifestWorkspaces(read.text) }));
  const lists = [...manifestLists, ...pnpmLists].map((read) => read.list ?? []);
  return {
    patterns: lists.flat().flatMap((pattern) => {
      const segments = patternSegments(pattern, realRoot);
      return segments === undefined ? [] : [segments];
    }),
    unreadable: [...manifestLists, ...pnpmLists].filter((read) => read.list === undefined).map((read) => read.rel),
  };
}

const NO_UNENTERED: UnenteredSources = { entries: [], unreadable: [] };

/** The second pass over the folders the walk skipped (review-unentered.ts), with the root's workspace patterns and every manifest's local dependencies (review-local-deps.ts). */
async function skippedSources(realRoot: string, listing: readonly TreeEntry[], hookDirs: ReadonlySet<string>, options: HookSourcesOptions, read: Reader): Promise<UnenteredSources> {
  const folders = options.unentered ?? [];
  if (folders.length === 0) return NO_UNENTERED;
  const workspaces = await workspacePatterns(realRoot, listing, read);
  const linked = await patternsThroughLinks(realRoot, listing, workspaces.patterns);
  const plan = {
    folders,
    hookDirs,
    workspaces: linked.patterns,
    maxEntries: options.maxUnenteredEntries ?? UNENTERED_MAX_ENTRIES,
    maxWholeEntries: options.maxWholeEntries ?? UNENTERED_MAX_ENTRIES,
  };
  const found = await unenteredWithDependencies(realRoot, plan, listing, async (entry) => (await read(entry, "package")).text);
  return { entries: found.entries, unreadable: [...workspaces.unreadable, ...linked.unreadable, ...found.unreadable] };
}

/** Options of hookSources. */
export interface HookSourcesOptions {
  /** Folders the walk listed but never entered (review-unentered.ts). */
  readonly unentered?: readonly UnenteredFolder[];
  /** Test seam: the second pass's entry cap for hook and workspace folders (default UNENTERED_MAX_ENTRIES). */
  readonly maxUnenteredEntries?: number;
  /** What the walk's listing cap left, for the tracked copy-in-excluded folders read whole (default UNENTERED_MAX_ENTRIES). */
  readonly maxWholeEntries?: number;
  /** The repository's facts (review-git.ts), when the caller already read them. */
  readonly git?: GitFacts;
}

interface Lefthook {
  readonly dirs: readonly string[];
  readonly rcFiles: readonly string[];
  readonly unreadable: readonly string[];
}

/** lefthook's `source_dir` / `source_dir_local` folders and `rc` files, from the listing's lefthook configs (review-lefthook.ts). */
async function lefthookOf(realRoot: string, listing: readonly TreeEntry[], read: Reader): Promise<Lefthook> {
  const configs = listing.filter((entry) => entry.type !== "directory" && LEFTHOOK_CONFIG.test(foldName(baseOf(entry.path))));
  const reads = await Promise.all(configs.map((entry) => read(entry, "hook")));
  const settings = reads.flatMap((config) => (config.text === undefined ? [] : [lefthookSettings(realRoot, config.rel, config.text)]));
  return {
    dirs: settings.flatMap((setting) => setting.hookDirs),
    rcFiles: [...new Set(settings.flatMap((setting) => setting.rcFiles))],
    unreadable: settings.flatMap((setting) => setting.unreadable),
  };
}

/** lefthook `rc` files: read as shell hook files; one that exists but can't be read is unreadable, a missing one runs nothing yet. */
async function rcFiles(realRoot: string, rels: readonly string[]): Promise<{ readonly files: readonly HookFile[]; readonly unreadable: readonly string[] }> {
  const files: HookFile[] = [];
  const unreadable: string[] = [];
  for (const rel of rels) {
    const exists = await lstat(path.join(realRoot, ...rel.split("/"))).then(() => true, (error: NodeJS.ErrnoException) => !ABSENT.has(error.code ?? ""));
    if (!exists) continue;
    const text = await readRealText(realRoot, rel);
    if (text === undefined) unreadable.push(rel);
    else files.push({ path: rel, text, kind: "shell" });
  }
  return { files, unreadable };
}

/**
 * The custom configs generated pre-commit hooks name (S9R3-01, J22), read as pre-commit YAML hook sources so
 * a change to one is flagged and the commands in it are followed. A config outside the root, or one that
 * exists but can't be read, is unreadable. An absent one is a hook file with no text yet (J30): the copy
 * creating it is raised `called-by-hook`, since the next commit runs what it says.
 */
async function preCommitConfigs(realRoot: string, hooks: readonly HookFile[]): Promise<{ readonly files: readonly HookFile[]; readonly unreadable: readonly string[] }> {
  const named = [...new Set(hooks.flatMap((file) => {
    const config = preCommitConfigOf(file.text);
    return config === undefined ? [] : [config];
  }))];
  const files: HookFile[] = [];
  const unreadable: string[] = [];
  for (const raw of named) {
    const rel = raw.replace(/^\.\//u, "");
    if (path.isAbsolute(rel) || rel.split("/").some((segment) => segment === ".." || segment === "")) {
      unreadable.push(raw);
      continue;
    }
    const exists = await lstat(path.join(realRoot, ...rel.split("/"))).then(() => true, (error: NodeJS.ErrnoException) => !ABSENT.has(error.code ?? ""));
    const text = exists ? await readRealText(realRoot, rel) : "";
    if (text === undefined) unreadable.push(rel);
    else files.push({ path: rel, text, kind: "yaml" });
  }
  return { files, unreadable };
}

/** Each hook file with the kind its place gives it (review-hook-commands.ts); named configs keep the kind of their name. */
function withKinds(files: readonly HookFile[], dirs: ReadonlySet<string>, huskyRunners: readonly string[]): HookFile[] {
  return files.map((file) => {
    if (file.kind !== undefined) return file;
    const kind = placedFileKind(file.path, file.text, dirs, huskyRunners);
    return kind === undefined ? file : { ...file, kind };
  });
}

/** Reads every hook and manifest source of the listing (plus `.git/hooks`, the skipped folders and ancestor workspace roots); reports the ones it couldn't read. */
export async function hookSources(realRoot: string, listing: readonly TreeEntry[], options: HookSourcesOptions = {}): Promise<HookSources> {
  const git = options.git ?? (await gitFacts(realRoot));
  const read = cachedReader(realRoot);
  const lefthook = await lefthookOf(realRoot, listing, read);
  const listedDirs: ReadonlySet<string> = new Set([...git.hookDirs, ...huskyDirs(listing), ...lefthook.dirs]);
  const skipped = await skippedSources(realRoot, listing, listedDirs, options, read);
  const entries = [...listing, ...skipped.entries];
  const husky = [...huskyDirs(listing), ...huskyDirs(skipped.entries)];
  const dirs: ReadonlySet<string> = new Set([...listedDirs, ...husky]);
  const candidates = [...entries, ...git.hookEntries].flatMap((entry) => {
    const kind = entry.type === "directory" ? undefined : sourceKind(entry.path, dirs);
    return kind === undefined ? [] : [{ entry, kind }];
  });
  const reads = await Promise.all(candidates.map(({ entry, kind }) => read(entry, kind)));
  const present = reads.flatMap((read) => (read.text === undefined ? [] : [{ ...read, text: read.text }]));
  // A linked source counts under both names: the link and the in-project file it names.
  const hookFiles = present.filter((read) => read.kind === "hook").flatMap((read) => [
    hookFile(read.rel, read.text),
    ...(read.alias !== undefined ? [hookFile(read.alias, read.text)] : []),
  ]);
  const manifests = present.filter((read) => read.kind === "package");
  const rootManifests = manifests.filter((read) => !read.rel.includes("/"));
  const rootManifest = rootManifests[0];
  const rc = await rcFiles(realRoot, lefthook.rcFiles);
  const preCommit = await preCommitConfigs(realRoot, [...git.hookFiles, ...hookFiles]);
  const ancestors = await ancestorManifests(realRoot);
  const huskyRunners = husky.map((dir) => `${dir}/_`);
  return {
    packageJson: rootManifest?.text ?? null,
    workspaceManifests: manifests.filter((read) => read !== rootManifest).map((read) => ({ path: read.rel, text: read.text })),
    ancestorManifests: ancestors.manifests,
    hookFiles: withKinds([...git.hookFiles, ...hookFiles, ...rc.files, ...preCommit.files], dirs, huskyRunners),
    hookFolders: [...dirs],
    unreadableHookFiles: [
      ...git.unreadable,
      ...skipped.unreadable,
      ...lefthook.unreadable,
      ...rc.unreadable,
      ...preCommit.unreadable,
      ...ancestors.unreadable,
      ...linkedHookFolders(entries, dirs),
      ...unmodelledSources(entries),
      ...nestedRepos(entries),
      ...reads.filter((read) => read.text === undefined).map((read) => read.rel),
      // A manifest that is not a JSON object: what a package manager would run from it is unknown.
      ...manifests.filter((read) => parseObject(read.text) === undefined).map((read) => read.rel),
    ],
  };
}
