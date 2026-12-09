/**
 * `called-by-hook` (spec §15.9.2, S18): the paths the real project runs on its own at install or
 * commit time. Over-matches on purpose (A13.12 Risk 16) and fails closed by construction (S9 sec round 4):
 *  - the commands: the install scripts of every manifest (root, workspace packages from their own folder,
 *    ancestor workspace roots), its hook-manager keys (husky, simple-git-hooks, lint-staged, npm
 *    `pre-commit` / `precommit` / `pre-push`, yorkie `gitHooks`, `config.ghooks`, `prisma`, the patch files of
 *    `pnpm.patchedDependencies`, which pnpm applies to the code its hooks run), and every hook
 *    source read by its format (review-hook-commands.ts), from the root and every folder above the file;
 *  - every word of a command may name a path or a package script (review-command-model.ts); scripts are
 *    followed to a fixpoint in every manifest (`pre<name>` and `post<name>` too), cycles end on their own;
 *  - a named path counts as every file the runtimes resolve it to, and through in-project links
 *    (flags-hook-targets.ts); the folder of a code file named directly (`x`, `x.<ext>`, not a folder's
 *    index) that exists is a hook folder (R1-09: what the script loads next to it runs too);
 *  - anything a reader or the command model can't model is unmodelled: the caller flags every change.
 * Pure.
 */
import { z } from "zod";
import { foldName } from "../../fs/deny.js";
import { canonicalKey } from "../canonical.js";
import { readCommandText, readScriptLines, type CommandReading } from "./review-command-model.js";
import { CODE_FILE, directTargets, expandTarget, globPattern, linkMap, nameable, projectRel, throughLinks, type LinkMap, type LinkTarget, type Mains } from "./flags-hook-targets.js";
import { packageMap, packageTargets, type PackageMap } from "./flags-hook-packages.js";
import { hookTextCommands, type HookTextKind } from "./review-hook-commands.js";

export type { LinkTarget } from "./flags-hook-targets.js";

export interface HookFile {
  /** Relative POSIX path, e.g. `.husky/pre-commit` (`../package.json` for an ancestor manifest). */
  readonly path: string;
  readonly text: string;
  /** How to read it (review-hook-commands.ts); by its name when absent. */
  readonly kind?: HookTextKind;
  /** A task runner's file: read only when a hook command names one of these programs (`make`, `deno`…). */
  readonly runBy?: readonly string[];
}

/** The real project's files the tables read (through the hardened read, by the caller). */
export interface RealProjectFiles {
  /** The root `package.json`. */
  readonly packageJson: string | null;
  /**
   * Every other real `package.json` below the root (workspace packages, `packages/*`, `apps/*`…):
   * npm, pnpm and yarn run their install scripts too, from the package's own folder.
   */
  readonly workspaceManifests: readonly HookFile[];
  /** `package.json` of ancestor workspace roots whose workspaces reach the project (`../package.json`). */
  readonly ancestorManifests?: readonly HookFile[];
  /** Every real hook file and hook config file (review-hook-sources.ts); the file itself counts too. */
  readonly hookFiles: readonly HookFile[];
  /** Hook or manifest sources that exist but could not be read or modelled: fail closed. */
  readonly unreadableHookFiles?: readonly string[];
  /**
   * Folded folders whose files run as hooks by where they are (`core.hooksPath`, a husky folder, lefthook
   * `source_dir`): a file added or changed anywhere below one is `called-by-hook`, whatever the hook files name.
   */
  readonly hookFolders?: readonly string[];
  /** The realpath'd root, to place absolute and `..` paths; without it they are left out. */
  readonly root?: string;
  /** The listing's in-root links (review-facts.ts). */
  readonly links?: readonly LinkTarget[];
  /** Real files of the listing, relative: a named code file that exists makes its folder a hook folder. */
  readonly files?: readonly string[];
}

export const INSTALL_SCRIPTS = ["preinstall", "install", "postinstall", "prepare", "preprepare", "postprepare", "prepublish", "dependencies", "pnpm:devPreinstall"];
/** Manifest keys whose strings are hook commands or script names (a path into nested keys is `a.b`). */
export const HOOK_CONFIG_KEYS = ["husky", "simple-git-hooks", "pre-commit", "precommit", "pre-push", "prepush", "lint-staged", "gitHooks", "config.ghooks", "prisma", "pnpm.patchedDependencies"];

const jsonObject = z.record(z.string(), z.unknown());
export type JsonObject = z.infer<typeof jsonObject>;

/** A JSON object; npm (json-parse-even-better-errors) skips a leading UTF-8 BOM, so this does too. */
export function parseObject(text: string | null | undefined): JsonObject | undefined {
  if (text === null || text === undefined) return undefined;
  try {
    const parsed = jsonObject.safeParse(JSON.parse(text.replace(/^\uFEFF/u, "")));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

export const objectAt = (value: unknown): JsonObject => {
  const parsed = jsonObject.safeParse(value);
  return parsed.success ? parsed.data : {};
};

export function stringsIn(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(stringsIn);
  return value !== null && typeof value === "object" ? Object.values(objectAt(value)).flatMap(stringsIn) : [];
}

const valueAt = (manifest: JsonObject, dotted: string): unknown =>
  dotted.split(".").reduce<unknown>((value, key) => objectAt(value)[key], manifest);

interface HookCommand {
  /** What the risky line names (`postinstall`, `.husky/pre-commit`, `postinstall → setup`). */
  readonly source: string;
  readonly command: string;
  /** Folders the command runs from, relative to the root ("" is the root). */
  readonly folders: readonly string[];
  /** The file whose model this is: unmodelled commands make it unreadable. */
  readonly origin: string;
  /** What the risky line shows instead of the command (a string literal's source line). */
  readonly display?: string;
  /** Already read (a script's lines are read in order). */
  readonly reading?: CommandReading;
}

interface Script {
  readonly name: string;
  readonly command: string;
  readonly folder: string;
  readonly manifest: string;
}

const folderOf = (rel: string): string => (rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "");
const manifestFolder = (rel: string): string => folderOf(rel);

function manifestCommands(text: string | null, rel: string): HookCommand[] {
  const manifest = parseObject(text) ?? {};
  const scripts = objectAt(manifest["scripts"]);
  const folders = [manifestFolder(rel)];
  const fromScripts = INSTALL_SCRIPTS.flatMap((name) => stringsIn(scripts[name]).map((command) => ({ source: name, command, folders, origin: rel })));
  const fromConfigs = HOOK_CONFIG_KEYS.flatMap((key) => stringsIn(valueAt(manifest, key)).map((command) => ({ source: key, command, folders, origin: rel })));
  return [...fromScripts, ...fromConfigs];
}

function scriptsOf(text: string | null, rel: string): Script[] {
  const scripts = objectAt(parseObject(text)?.["scripts"]);
  return Object.entries(scripts).flatMap(([name, command]) => (typeof command === "string" ? [{ name, command, folder: manifestFolder(rel), manifest: rel }] : []));
}

/** The root and every folder above the file: lint-staged runs a config's tasks in its own folder, husky hooks often `cd` into one. */
function ancestorFolders(file: string): string[] {
  const parts = file.split("/").slice(0, -1);
  return ["", ...parts.map((_part, index) => parts.slice(0, index + 1).join("/"))];
}

interface Sources {
  readonly commands: readonly HookCommand[];
  readonly unmodelled: readonly string[];
}

function hookFileCommands(hookFiles: readonly HookFile[]): Sources {
  const commands: HookCommand[] = [];
  const unmodelled: string[] = [];
  for (const file of hookFiles) {
    const read = hookTextCommands(file);
    if (read === undefined) {
      unmodelled.push(file.path);
      continue;
    }
    const folders = [...ancestorFolders(file.path), ...read.roots];
    const displayed = fileCommands(file.path, read.commands, folders, read.script === true).map((command, index) => {
      const display = read.displays?.[index];
      return display === undefined ? command : { ...command, display };
    });
    commands.push(...displayed);
  }
  return { commands, unmodelled };
}

/** A hook file's commands; a script's lines are read in order, or as one text when a line can't stand alone. */
function fileCommands(origin: string, texts: readonly string[], folders: readonly string[], script: boolean): HookCommand[] {
  const lines = script ? readScriptLines(texts, folders) : undefined;
  if (script && lines === undefined) return [{ source: origin, command: texts.join("\n"), folders, origin }];
  return texts.map((command, index) => {
    const reading = lines?.[index];
    return { source: origin, command, folders, origin, ...(reading !== undefined ? { reading } : {}) };
  });
}

const MANIFEST_LABEL = "package.json";

/** Every manifest the tables read, with the label of the root one. */
function manifests(files: RealProjectFiles): readonly HookFile[] {
  return [
    ...(files.packageJson === null ? [] : [{ path: MANIFEST_LABEL, text: files.packageJson }]),
    ...files.workspaceManifests,
    ...(files.ancestorManifests ?? []),
  ];
}

interface Read {
  readonly hook: HookCommand;
  readonly reading: CommandReading;
}

const read = (hook: HookCommand): Read => ({ hook, reading: hook.reading ?? readCommandText(hook.command, hook.folders) });

/**
 * npm's fixed aliases and the lifecycle scripts a command runs besides `<name>`, `pre<name>` and
 * `post<name>` (S9R2-07): `npm t`, `npm it`, `npm restart` (restart, or stop and start), `npm publish`
 * and `npm pack` (prepublishOnly, prepack, prepare, postpack), `npm version`. Install aliases need no row:
 * every manifest's install scripts are read anyway.
 */
const SCRIPT_ALIASES: Readonly<Record<string, readonly string[]>> = {
  t: ["test"],
  tst: ["test"],
  it: ["test"],
  cit: ["test"],
  sit: ["test"],
  "install-test": ["test"],
  "install-ci-test": ["test"],
  "clean-install-test": ["test"],
  restart: ["restart", "stop", "start"],
  publish: ["prepublishOnly", "prepack", "prepare", "postpack", "publish"],
  pack: ["prepack", "prepare", "postpack"],
  version: ["version"],
};

/** A word's script names: itself, npm's aliases, and each part of a `project:target` word (nx, turbo). */
function scriptNames(word: string): string[] {
  const parts = word.includes(":") ? word.split(":").filter((part) => part !== "") : [];
  return [word, ...(SCRIPT_ALIASES[word] ?? []), ...parts];
}

/** The scripts a reading names (exact names, globs), with npm's `pre` and `post` scripts around each. */
function namedScripts(reading: CommandReading, scripts: readonly Script[]): Script[] {
  const names = new Set(reading.scriptWords.flatMap(scriptNames).flatMap((word) => [word, `pre${word}`, `post${word}`]));
  const globs = reading.scriptGlobs.map(globPattern);
  const named = scripts.filter((script) => names.has(script.name) || globs.some((glob) => glob.test(script.name)));
  const around = new Set(named.flatMap((script) => [`pre${script.name}`, `post${script.name}`]));
  return [...named, ...scripts.filter((script) => around.has(script.name))];
}

/**
 * Commands a script hands to a runner that reads them from elsewhere in its manifest (S9R2-09): wireit's
 * `wireit.<name>` entry (every string: `command`, `dependencies`…), and run-script-os's `<name>:<os>` scripts.
 */
function delegated(script: Script, reading: CommandReading, scripts: readonly Script[], parsed: ReadonlyMap<string, JsonObject>): { readonly commands: string[]; readonly scripts: Script[] } {
  const words = new Set(reading.scriptWords);
  const wireit = words.has("wireit") ? stringsIn(objectAt(parsed.get(script.manifest)?.["wireit"])[script.name]) : [];
  const variants = words.has("run-script-os") ? scripts.filter((other) => other.manifest === script.manifest && other.name.startsWith(`${script.name}:`)) : [];
  return { commands: wireit, scripts: variants };
}

/** The hook commands and every script they reach, to a fixpoint (a script is read once per manifest). */
function followScripts(start: readonly HookCommand[], scripts: readonly Script[], manifestFiles: readonly HookFile[]): Read[] {
  const parsed = new Map(manifestFiles.map((manifest) => [manifest.path, parseObject(manifest.text) ?? {}]));
  const all = start.map(read);
  const seen = new Set<string>();
  const follow = (current: Read, script: Script): void => {
    const key = `${script.manifest}\0${script.name}`;
    if (seen.has(key)) return;
    seen.add(key);
    const source = `${current.hook.source} → ${script.name}`;
    const next = read({ source, command: script.command, folders: [script.folder], origin: script.manifest });
    all.push(next);
    const handed = delegated(script, next.reading, scripts, parsed);
    for (const command of handed.commands) all.push(read({ source: `${source} (wireit)`, command, folders: [script.folder], origin: script.manifest }));
    for (const variant of handed.scripts) follow(next, variant);
  };
  for (let at = 0; at < all.length; at += 1) {
    const current = all[at];
    if (current === undefined) break;
    for (const script of namedScripts(current.reading, scripts)) follow(current, script);
  }
  return all;
}

interface Active {
  readonly files: readonly HookFile[];
  readonly reads: readonly Read[];
  readonly unmodelled: readonly string[];
}

/** The program a word runs, as a task runner's `runBy` names it (`/usr/bin/make` → `make`). */
const runnerWord = (word: string): string => (word.split(/[\\/]/u).pop() ?? "").toLowerCase().replace(/\.(?:exe|cmd)$/u, "");

/** Every command the hook table follows: task runners' files join once a followed command names their program (to a fixpoint). */
function activeHookFiles(files: RealProjectFiles): Active {
  const all = manifests(files);
  const scripts = all.flatMap((manifest) => scriptsOf(manifest.text, manifest.path));
  const fromManifests = all.flatMap((manifest) => manifestCommands(manifest.text, manifest.path));
  let active = files.hookFiles.filter((file) => file.runBy === undefined);
  for (;;) {
    const fromFiles = hookFileCommands(active);
    const reads = followScripts([...fromManifests, ...fromFiles.commands], scripts, all);
    const words = new Set(reads.flatMap((entry) => entry.reading.scriptWords.map(runnerWord)));
    const joining = files.hookFiles.filter((file) => file.runBy !== undefined && !active.includes(file) && file.runBy.some((program) => words.has(program)));
    if (joining.length === 0) return { files: active, reads, unmodelled: fromFiles.unmodelled };
    active = [...active, ...joining];
  }
}

/** The facts the classifier asks of the hook table. */
export interface HookModel {
  /** Canonical path → the hook lines that run it (`source: command`). */
  readonly index: ReadonlyMap<string, readonly string[]>;
  readonly globs: readonly { readonly pattern: RegExp; readonly line: string }[];
  /** Sources whose commands the review can't model: every present change is flagged. */
  readonly unmodelled: readonly string[];
  /** Folded folders below which a change is `called-by-hook`, with the line that says why. */
  readonly folders: readonly { readonly folder: string; readonly line: string }[];
}

function mainsOf(files: RealProjectFiles): Mains {
  const entries = manifests(files).flatMap((manifest) => {
    const main = parseObject(manifest.text)?.["main"];
    const folder = projectRel(manifestFolder(manifest.path) || ".", files.root);
    return typeof main === "string" && folder !== undefined ? [[folder, main] as const] : [];
  });
  return new Map(entries);
}

interface Builder {
  readonly root: string | undefined;
  readonly mains: Mains;
  readonly packages: PackageMap;
  readonly links: LinkMap;
  /** Canonical keys of the listing's real files. */
  readonly existing: ReadonlySet<string>;
  readonly index: Map<string, string[]>;
  readonly globs: { readonly pattern: RegExp; readonly line: string }[];
  readonly unmodelled: Set<string>;
  readonly folders: Map<string, string>;
}

/** The canonical keys `rels` reach through the links; marks the origin unmodelled when a link can't be placed. */
function linkedKeys(builder: Builder, platform: NodeJS.Platform, origin: string, rels: readonly string[]): Set<string> {
  const keys = new Set<string>();
  for (const candidate of rels) {
    const linked = throughLinks(candidate, builder.links);
    if (linked.unmodelled) builder.unmodelled.add(origin);
    for (const target of linked.rels) keys.add(canonicalKey(target, platform));
  }
  return keys;
}

function addTargets(builder: Builder, platform: NodeJS.Platform, entry: Read): void {
  const line = `${entry.hook.source}: ${entry.hook.display ?? entry.hook.command}`;
  const rels = entry.reading.paths.flatMap((raw) => {
    const rel = projectRel(raw, builder.root);
    return rel === undefined || !nameable(rel) ? [] : [rel];
  });
  const named = entry.reading.scriptWords.map((word) => packageTargets(builder.packages, word));
  const expanded = [...rels, ...named.flatMap((target) => target.folders)].flatMap((rel) => expandTarget(rel, builder.mains));
  const direct = [...rels.flatMap(directTargets), ...named.flatMap((target) => target.files)];
  const keys = linkedKeys(builder, platform, entry.hook.origin, [...expanded, ...direct]);
  for (const key of keys) builder.index.set(key, [...(builder.index.get(key) ?? []), line]);
  for (const key of linkedKeys(builder, platform, entry.hook.origin, direct)) {
    const folder = folderOf(key);
    if (folder !== "" && CODE_FILE.test(key) && builder.existing.has(key) && !builder.folders.has(folder)) builder.folders.set(folder, `${folder}/: (folder of ${line})`);
  }
  for (const raw of entry.reading.globs) {
    const rel = projectRel(raw, builder.root);
    if (rel !== undefined && rel !== "") builder.globs.push({ pattern: globPattern(rel), line });
  }
}

/** The hook table of the real project (module comment). */
export function hookModel(files: RealProjectFiles, platform: NodeJS.Platform): HookModel {
  const builder: Builder = {
    root: files.root,
    mains: mainsOf(files),
    packages: packageMap(manifests(files), files.files ?? []),
    links: linkMap(files.links ?? []),
    existing: new Set((files.files ?? []).map((file) => canonicalKey(file, platform))),
    index: new Map(),
    globs: [],
    unmodelled: new Set(),
    folders: new Map(),
  };
  const active = activeHookFiles(files);
  // A hook file runs by itself: changing it changes what runs on commit or install.
  for (const file of active.files) {
    const key = canonicalKey(file.path, platform);
    builder.index.set(key, [...(builder.index.get(key) ?? []), `${file.path}: (hook file)`]);
  }
  for (const source of active.unmodelled) builder.unmodelled.add(source);
  for (const entry of active.reads) {
    if (entry.reading.unmodelled) builder.unmodelled.add(entry.hook.origin);
    addTargets(builder, platform, entry);
  }
  return {
    index: builder.index,
    globs: builder.globs,
    unmodelled: [...builder.unmodelled],
    folders: [...builder.folders].map(([folder, line]) => ({ folder, line })),
  };
}

/** The hook lines that name `key` (its canonical path), by name or by a glob. */
export function hookLinesFor(model: HookModel, key: string, relPath: string): readonly string[] {
  const globbed = model.globs.filter((glob) => glob.pattern.test(key) || glob.pattern.test(relPath)).map((glob) => glob.line);
  return [...(model.index.get(key) ?? []), ...globbed];
}

/** `<folder>/: (hook folder)` for every hook folder the path lies below (folded, any case), and the folders of named scripts. */
export function hookFolderLines(files: RealProjectFiles, relPath: string, model?: HookModel): readonly string[] {
  const folded = relPath.split("/").map(foldName).join("/");
  const placed = (files.hookFolders ?? []).filter((folder) => folder !== "" && folded.startsWith(`${folder}/`)).map((folder) => `${folder}/: (hook folder)`);
  const named = (model?.folders ?? []).filter((entry) => folded.startsWith(`${foldName(entry.folder)}/`) || folded.startsWith(`${entry.folder}/`)).map((entry) => entry.line);
  return [...placed, ...named];
}

export const hasStartScript = (packageJson: string | null): boolean => typeof objectAt(parseObject(packageJson)?.["scripts"])["start"] === "string";
