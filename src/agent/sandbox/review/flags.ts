/**
 * Review flag and block tables (spec §15.9.2, S18), on canonical names (§15.9.3) against the merged
 * tree: the real project's current listing plus every change in the set (§15.9.1 step 8).
 *
 * Pure: it reads no file and spawns nothing. review/changes.ts (S22) gathers the facts (lstat types
 * and modes, the quarantined bytes, the real target, the ignore matcher, the real package.json and
 * hook files) and apply.ts re-runs `classifyChanges` on the final selection, because ticking or
 * unticking entries changes the merged tree (§15.9.5). The tables over-match on purpose (A13.12
 * Risk 16): when unsure, flag or block; never let a dangerous file reach the real project silently.
 *
 * The name rules live in flags-rules.ts, the content sniffers in flags-sniff.ts, `called-by-hook` in
 * flags-hooks.ts and the inline risky lines in flags-risky.ts; this file re-exports what callers use.
 */
import path from "node:path";
import type { Localized } from "../../../catalog/schema.js";
import { deniedByName } from "../../fs/deny.js";
import { canonical, canonicalKey, foldComponent, type CanonicalComponent } from "../canonical.js";
import type { BlockReason, ChangeKind, FlagReason } from "../types.js";
import { hasStartScript, hookFolderLines, hookLinesFor, hookModel, type HookModel, type RealProjectFiles } from "./flags-hooks.js";
import { capLines, riskyLinesFor, textOf, type RiskInput } from "./flags-risky.js";
import {
  COPY_IN_EXCLUDED,
  EXECUTABLE_NAMES,
  FLAG_RULES,
  GIT_METADATA_NAMES,
  HOST_AUTORUN,
  LAUNCHER,
  PYTHON_SITE_FOLDERS,
  matchesAny,
} from "./flags-rules.js";
import { hasExecutableMagic, isBinaryContent, sniffGitConfig } from "./flags-sniff.js";
import { isMediaEntry } from "./flags-media.js";
import { SHAPE_FLAGS, shapeFlags } from "./flags-shape.js";

export type { HookFile, LinkTarget, RealProjectFiles } from "./flags-hooks.js";
export { MAX_RISKY_LINES, MAX_RISKY_LINE_LENGTH } from "./flags-risky.js";
export { hasExecutableMagic, isBinaryContent, sniffGitConfig, type GitConfigSniff } from "./flags-sniff.js";
export { hasMediaMagic, isMediaEntry, MEDIA_EXTENSIONS } from "./flags-media.js";
export { GIT_HOOK_NAMES, SHAPE_FLAGS } from "./flags-shape.js";

/* ───────────────────────── Limits ───────────────────────── */

/** A file over this `lstat` size is never opened or hashed (`too-large`, §15.9.1 step 3). */
export const REVIEW_FILE_MAX_BYTES = 50_000_000;
/**
 * Text over this size is blocked as `too-large`; a binary up to the file cap is only flagged. Content
 * over it is not sniffed or diffed: such an entry is already blocked (text) or flagged (`binary`).
 */
export const REVIEW_TEXT_MAX_BYTES = 5_000_000;

/* ───────────────────────── Copy (§15.9.2 es / en columns) ───────────────────────── */

export const BLOCK_LABELS: Readonly<Record<BlockReason, Localized>> = {
  "git-dir": { es: "dentro de .git: freevibe nunca lo cambia", en: "inside .git: freevibe never changes it" },
  "git-metadata": { es: "parece una carpeta interna de git: git podría ejecutar algo solo con entrar en ella", en: "looks like git's internal folder: git could run something just by entering it" },
  "deny-list": { es: "archivo protegido: freevibe no lo escribe", en: "protected file: freevibe doesn't write it" },
  launcher: { es: "se abre o se ejecuta con un doble clic", en: "opens or runs with a double click" },
  "host-autorun": { es: "tu ordenador lo ejecuta o lo carga solo (al instalar, al compilar o al abrir otra IA o tu editor)", en: "your computer runs or loads it on its own (on install, on build, or when another AI tool or your editor opens)" },
  "excluded-path": { es: "freevibe no copió esto: no puede revisar qué cambiaría", en: "freevibe didn't copy this, so it can't review what would change" },
  "executable-format": { es: "programa ya compilado: no se puede revisar, y tu ordenador podría cargarlo en lugar de tu código", en: "compiled program: it can't be reviewed, and your computer could load it instead of your code" },
  symlink: { es: "enlace simbólico: freevibe no copia enlaces", en: "symbolic link: freevibe doesn't copy links" },
  "special-file": { es: "archivo especial", en: "special file" },
  "name-collision": { es: "choca con «{other}» al ignorar mayúsculas: en tu ordenador sobrescribiría ese archivo", en: 'clashes with "{other}" when case is ignored: on your computer it would overwrite that file' },
  "short-name": { es: "nombre corto de Windows: podría apuntar a otro archivo", en: "Windows short name: it could point to another file" },
  "real-path-symlink": { es: "la carpeta de destino es un enlace en tu proyecto", en: "the target folder is a link in your project" },
  "too-large": { es: "demasiado grande para revisarlo", en: "too large to review" },
  ignored: { es: "ignorado por git", en: "ignored by git" },
  "review-incomplete": { es: "freevibe no pudo leer todo tu proyecto para revisarlo: no se aplica nada", en: "freevibe couldn't read your whole project to review it, so nothing is applied" },
};

export const FLAG_LABELS: Readonly<Record<FlagReason, Localized>> = {
  deletion: { es: "la IA lo borró", en: "the AI deleted it" },
  binary: { es: "binario: no se puede revisar línea a línea", en: "binary: can't be reviewed line by line" },
  "package-manifest": { es: "cambia lo que se ejecuta al instalar o al usar el proyecto", en: "changes what runs when you install or use the project" },
  lockfile: { es: "cambia de dónde se descargan los paquetes", en: "changes where packages are downloaded from" },
  "build-runner": { es: "se ejecuta al compilar o arrancar el proyecto", en: "runs when you build or start the project" },
  ci: { es: "se ejecuta en tu integración continua, con sus secretos", en: "runs in your CI, with its secrets" },
  "editor-autorun": { es: "tu editor o git pueden ejecutarlo solos al abrir o guardar", en: "your editor or git can run it by itself on open or save" },
  "git-adjacent": { es: "cambia cómo git trata tus archivos", en: "changes how git handles your files" },
  "ignore-file": { es: "dejaría de ocultar archivos (como .env) a git", en: "would stop hiding files (like .env) from git" },
  instructions: { es: "cambia las instrucciones que freevibe u otras IA siguen", en: "changes the instructions freevibe or other AI tools follow" },
  "exec-bit": { es: "se volvió ejecutable: se aplica el contenido, no el permiso", en: "became executable: the content is applied, not the permission" },
  "runs-on-host": { es: "tu ordenador lo ejecuta como programa (o con npm start)", en: "your computer runs it as a program (or with npm start)" },
  "called-by-hook": { es: "lo ejecuta un script que corre solo al instalar o al hacer commit", en: "a script that runs on its own on install or commit runs it" },
  "tool-config": { es: "tus herramientas y las extensiones del editor lo ejecutan como código", en: "your tools and editor extensions run it as code" },
  "git-hook-name": { es: "tiene nombre de hook de git: git lo ejecuta solo si está en tu carpeta de hooks", en: "named like a git hook: git runs it on its own if it is in your hooks folder" },
  "dot-path": { es: "archivo o carpeta oculta: tus herramientas y tu editor leen ahí su configuración", en: "hidden file or folder: your tools and editor read their settings there" },
  script: { es: "script: tus hooks o tus tareas pueden ejecutarlo", en: "script: your hooks or tasks can run it" },
  "project-config": { es: "configuración del proyecto: puede cambiar lo que ejecutan tus herramientas", en: "project settings: can change what your tools run" },
};

/** Group headers ({N} is a count). */
export const DELETION_GROUP_LABEL: Localized = { es: "La IA borró {N} archivos", en: "The AI deleted {N} files" };

/** One block per entry: the first reason in §15.9.2 table order wins. */
export const BLOCK_PRECEDENCE: readonly BlockReason[] = [
  "git-dir", "git-metadata", "deny-list", "launcher", "host-autorun", "excluded-path", "executable-format",
  "symlink", "special-file", "name-collision", "short-name", "real-path-symlink", "too-large", "ignored", "review-incomplete",
];

const FLAG_ORDER: readonly FlagReason[] = [
  "deletion", "binary", "package-manifest", "lockfile", "build-runner", "ci", "editor-autorun", "git-adjacent",
  "ignore-file", "instructions", "exec-bit", "runs-on-host", "called-by-hook", "tool-config",
  "git-hook-name", "dot-path", "script", "project-config",
];

/* ───────────────────────── Inputs and result ───────────────────────── */

export type EntryType = "file" | "directory" | "symlink" | "special";

/** One entry of the real project's listing: POSIX path relative to the root; folders (empty ones too) included. */
export interface TreeEntry {
  readonly path: string;
  readonly type: EntryType;
}

/** The real target of a change, from an `lstat` walk from the project root down. */
export interface RealTarget {
  readonly type: EntryType | "missing";
  readonly mode: number;
  readonly nlink: number;
  readonly size: number;
  /** Some component of the real target path, the last one included, is a symlink or junction. */
  readonly linkInPath: boolean;
}

export const MISSING_TARGET: RealTarget = { type: "missing", mode: 0, nlink: 0, size: 0, linkInPath: false };

export interface FlagChange {
  /** As found in the copy (deletions: as in the manifest), POSIX, relative to the root. */
  readonly path: string;
  readonly kind: ChangeKind;
  /** `lstat` type in the copy; null for deletions. */
  readonly copyType: "file" | "symlink" | "special" | null;
  readonly sizeInCopy: number;
  /** Mode in the copy; null for deletions. Required, so a caller can't drop it and lose `exec-bit`. */
  readonly copyMode: number | null;
  /** The manifest's mode (modified and deleted); null for added files. */
  readonly baseMode: number | null;
  /** Quarantined bytes of a regular file up to REVIEW_FILE_MAX_BYTES; absent fails closed (`too-large`). */
  readonly content?: Uint8Array;
  /** The `base/` bytes (modified and deleted), for the risky-line diff. */
  readonly baseContent?: Uint8Array;
  /** Required (pass MISSING_TARGET when there is none): dropping it would skip the real-target blocks. */
  readonly real: RealTarget;
}

export interface FlagContext {
  /**
   * The real project's complete current listing, spelled as on disk. Completeness matters: an
   * `added` change whose real target exists under a spelling missing from it is a `name-collision`.
   */
  readonly realListing: readonly TreeEntry[];
  /**
   * The union of the baseline ignore rules (manifest.ignoreFiles) and the real project's current
   * ones. Called with the path as found and with its canonical (folded) spelling: a hit on either counts.
   */
  readonly isIgnored: (relPath: string) => boolean;
  readonly realFiles: RealProjectFiles;
  readonly platform?: NodeJS.Platform;
  /**
   * The caller could not gather every fact above (a listing cap, an unreadable folder or ignore file, an
   * untrusted baseline): every change is blocked `review-incomplete`, after any block of its own.
   */
  readonly incomplete?: boolean;
}

export interface FlagVerdict {
  readonly path: string;
  readonly block: BlockReason | undefined;
  /** In §15.9.2 table order; computed for blocked entries too. */
  readonly flags: readonly FlagReason[];
  /** Untrusted text: display only through SafeText. */
  readonly riskyLines: readonly string[];
  /** For `name-collision`: the other spelling, the `{other}` of its label. ChangeEntry has no slot for it. */
  readonly collidesWith: string | undefined;
  /**
   * J0 media floor (flags-media.ts): a real image, font or audio/video file by its own path, first bytes and
   * mode alone. The group is media only when there is also no block and no flag.
   */
  readonly media: boolean;
}

/* ───────────────────────── Merged tree ───────────────────────── */

export interface MergedTree {
  /** Canonical folder key ("" is the root) → canonical child names. */
  readonly children: ReadonlyMap<string, ReadonlySet<string>>;
  /** Canonical key → every spelling seen (real listing first, then the changes), `/`-joined. */
  readonly spellings: ReadonlyMap<string, ReadonlySet<string>>;
}

const rawSegments = (relPath: string): string[] => relPath.split(/[\\/]/).filter((segment) => segment !== "" && segment !== ".");

/**
 * The real listing plus every change (deletions included: entries are never taken away, so apply's
 * re-run on a different selection only ever finds more). Parent folders are implied. Built with
 * local maps, returned read-only.
 */
export function buildMergedTree(realListing: readonly TreeEntry[], changes: readonly Pick<FlagChange, "path">[], platform: NodeJS.Platform = process.platform): MergedTree {
  const children = new Map<string, Set<string>>();
  const spellings = new Map<string, Set<string>>();
  const add = (relPath: string): void => {
    const raw = rawSegments(relPath);
    const folded = raw.map((segment) => foldComponent(segment, platform));
    for (let i = 0; i < raw.length; i += 1) {
      const parent = folded.slice(0, i).join("/");
      const key = folded.slice(0, i + 1).join("/");
      const kids = children.get(parent) ?? new Set<string>();
      kids.add(folded[i] ?? "");
      children.set(parent, kids);
      const spelled = spellings.get(key) ?? new Set<string>();
      spelled.add(raw.slice(0, i + 1).join("/"));
      spellings.set(key, spelled);
    }
  };
  for (const entry of realListing) add(entry.path);
  for (const change of changes) add(change.path);
  return { children, spellings };
}

/**
 * Folders git would treat as a repository (§15.9.2 `git-metadata` (b)): a `head` entry and either
 * `objects` and `refs` (any type, empty ones included) or `commondir`. Any type counts for `head`:
 * git also accepts a symlinked HEAD.
 */
export function gitLikeFolders(tree: MergedTree): ReadonlySet<string> {
  const found = new Set<string>();
  for (const [folder, kids] of tree.children) {
    if (kids.has("head") && ((kids.has("objects") && kids.has("refs")) || kids.has("commondir"))) found.add(folder);
  }
  return found;
}

const insideFolder = (folder: string, key: string): boolean => folder === "" || key.startsWith(`${folder}/`);

/** The other spelling of this path or of one of its folders, deepest first; undefined when none. */
function otherSpelling(tree: MergedTree, relPath: string, platform: NodeJS.Platform): string | undefined {
  const raw = rawSegments(relPath);
  for (let i = raw.length; i > 0; i -= 1) {
    const spelled = raw.slice(0, i).join("/");
    const others = tree.spellings.get(canonicalKey(spelled, platform)) ?? new Set<string>();
    for (const other of others) if (other !== spelled) return other;
  }
  return undefined;
}
/* ───────────────────────── Classification ───────────────────────── */

interface Prepared {
  readonly tree: MergedTree;
  readonly gitLike: ReadonlySet<string>;
  readonly hooks: HookModel;
  readonly hasStart: boolean;
  /** The real listing's paths exactly as spelled, `/`-joined. */
  readonly realSpellings: ReadonlySet<string>;
  readonly context: FlagContext;
  readonly platform: NodeJS.Platform;
}

interface ChangeFacts {
  readonly change: FlagChange;
  readonly real: RealTarget;
  readonly key: string;
  readonly spelled: string;
  readonly segments: readonly string[];
  readonly parts: readonly CanonicalComponent[];
  readonly binary: boolean;
  /** J0: media(entry), from the entry alone. */
  readonly media: boolean;
}

/** A leading separator or drive letter: never a project path (over-blocking). */
const ABSOLUTE = /^([\\/]|[A-Za-z]:)/;

const ignoredAnySpelling = (facts: ChangeFacts, prepared: Prepared): boolean =>
  prepared.context.isIgnored(facts.change.path) || prepared.context.isIgnored(facts.key);

function excludedPath(facts: ChangeFacts, prepared: Prepared): boolean {
  const { change, real, segments } = facts;
  if (ABSOLUTE.test(change.path)) return true;
  if (segments.some((segment) => COPY_IN_EXCLUDED.has(segment) || PYTHON_SITE_FOLDERS.has(segment))) return true;
  // A link or special file at the target has its own block (real-path-symlink, special-file).
  if (real.type === "missing" || real.type === "symlink" || real.type === "special") return false;
  if (real.type === "directory" || real.nlink > 1 || real.size > REVIEW_FILE_MAX_BYTES) return true;
  return change.kind === "added" && ignoredAnySpelling(facts, prepared);
}

/**
 * The canonical path matches another spelling, or (a guard that needs no fold) an added file's real
 * target exists although the listing has no entry spelled that way: the file system folded the name
 * in a way canonical() does not know.
 */
function nameCollision(facts: ChangeFacts, prepared: Prepared): boolean {
  const { change, real, parts } = facts;
  if (parts.some((part) => part.kind === "not-a-name")) return true;
  if (otherSpelling(prepared.tree, change.path, prepared.platform) !== undefined) return true;
  return change.kind === "added" && real.type !== "missing" && !prepared.realSpellings.has(facts.spelled);
}

function tooLarge(facts: ChangeFacts): boolean {
  const { change } = facts;
  if (change.sizeInCopy > REVIEW_FILE_MAX_BYTES) return true;
  if (change.content !== undefined && change.content.length > REVIEW_FILE_MAX_BYTES) return true;
  if (change.kind === "deleted" || change.copyType !== "file") return false;
  if (change.content === undefined) return true;
  return !facts.binary && change.content.length > REVIEW_TEXT_MAX_BYTES;
}

/** Every block that applies, as predicates in BLOCK_PRECEDENCE order. */
function blockChecks(facts: ChangeFacts, prepared: Prepared): Readonly<Record<BlockReason, () => boolean>> {
  const { change, real, key, segments, parts } = facts;
  const base = segments[segments.length - 1] ?? "";
  return {
    "git-dir": () => segments.includes(".git"),
    "git-metadata": () => (change.kind !== "deleted" && GIT_METADATA_NAMES.has(base)) || [...prepared.gitLike].some((folder) => insideFolder(folder, key)),
    // The canonical key too: deny.ts folds in one round, so `.ẞh` would pass it as written.
    "deny-list": () => deniedByName(change.path) !== undefined || deniedByName(key) !== undefined,
    launcher: () => matchesAny(LAUNCHER, segments),
    "host-autorun": () => matchesAny(HOST_AUTORUN, segments),
    "excluded-path": () => excludedPath(facts, prepared),
    "executable-format": () => matchesAny(EXECUTABLE_NAMES, segments) || (change.content !== undefined && hasExecutableMagic(change.content)),
    symlink: () => change.copyType === "symlink",
    "special-file": () => change.copyType === "special" || real.type === "special" || parts.some((part) => part.kind === "reserved-name"),
    "name-collision": () => nameCollision(facts, prepared),
    "short-name": () => parts.some((part) => part.kind === "short-name"),
    "real-path-symlink": () => real.linkInPath || real.type === "symlink",
    "too-large": () => tooLarge(facts),
    ignored: () => change.kind === "added" && ignoredAnySpelling(facts, prepared),
    "review-incomplete": () => prepared.context.incomplete === true,
  };
}

function flagChecks(facts: ChangeFacts, prepared: Prepared, copyText: string): Readonly<Record<FlagReason, () => boolean>> {
  const { change, real, key, segments } = facts;
  const present = change.kind !== "deleted";
  const byName = (flag: FlagReason): boolean => matchesAny(FLAG_RULES[flag] ?? [], segments);
  const execBits = (mode: number | null): boolean => ((mode ?? 0) & 0o111) !== 0;
  const shapes = new Set(present ? shapeFlags({ segments, content: change.content, childrenOf: (folder) => prepared.tree.children.get(folder) ?? new Set<string>() }) : []);
  return {
    deletion: () => change.kind === "deleted",
    // J0: a real media file is not flagged `binary` (its group says when it runs).
    binary: () => present && change.copyType === "file" && facts.binary && !facts.media,
    "package-manifest": () => byName("package-manifest"),
    lockfile: () => byName("lockfile"),
    "build-runner": () => byName("build-runner"),
    ci: () => byName("ci"),
    "editor-autorun": () => byName("editor-autorun"),
    "git-adjacent": () => byName("git-adjacent") || (present && sniffGitConfig(copyText).sections.length > 0),
    "ignore-file": () => byName("ignore-file"),
    instructions: () => byName("instructions"),
    "exec-bit": () => present && execBits(change.copyMode) && !execBits(change.baseMode),
    "runs-on-host": () => (change.kind === "modified" && execBits(real.mode)) || (present && key === "server.js" && !prepared.hasStart),
    // J0 §2.4: an unreadable source no longer flags every change (the card's sentence names it).
    "called-by-hook": () =>
      hookLinesFor(prepared.hooks, key, change.path).length > 0 ||
      (present && hookFolderLines(prepared.context.realFiles, change.path, prepared.hooks).length > 0),
    "tool-config": () => byName("tool-config"),
    "git-hook-name": () => present && shapes.has("git-hook-name"),
    "dot-path": () => present && shapes.has("dot-path"),
    script: () => present && shapes.has("script"),
    "project-config": () => present && shapes.has("project-config"),
  };
}

function factsOf(change: FlagChange, platform: NodeJS.Platform): ChangeFacts {
  const raw = rawSegments(change.path);
  const parts = raw.map((segment) => canonical(segment, platform));
  const binary = change.content === undefined ? change.copyType === "file" : isBinaryContent(change.content);
  const key = canonicalKey(change.path, platform);
  const segments = parts.map((part) => part.name);
  const media = change.kind !== "deleted" && change.copyType === "file" && isMediaEntry(segments, change.content, change.copyMode);
  return { change, real: change.real, key, spelled: raw.join("/"), segments, parts, binary, media };
}

/** Text to sniff and diff; "" over the text cap (such an entry is blocked `too-large` or flagged `binary`). */
const reviewText = (content: Uint8Array | undefined): string =>
  content !== undefined && content.length <= REVIEW_TEXT_MAX_BYTES ? textOf(content) : "";

function collisionPartner(change: FlagChange, prepared: Prepared): string {
  const other = otherSpelling(prepared.tree, change.path, prepared.platform);
  if (other !== undefined) return other;
  const folder = path.posix.dirname(change.path);
  return folder === "." ? change.path : folder;
}

function classifyOne(change: FlagChange, prepared: Prepared): FlagVerdict {
  const facts = factsOf(change, prepared.platform);
  const blocks = blockChecks(facts, prepared);
  const block = BLOCK_PRECEDENCE.find((reason) => blocks[reason]());
  const copyText = reviewText(change.content);
  const checks = flagChecks(facts, prepared, copyText);
  const raised = FLAG_ORDER.filter((reason) => checks[reason]());
  // §2.3 item 3: the shape reasons show only when no table or model reason does.
  const flags = raised.some((flag) => !SHAPE_FLAGS.has(flag)) ? raised.filter((flag) => !SHAPE_FLAGS.has(flag)) : raised;
  const input: RiskInput = {
    key: facts.key,
    base: reviewText(change.baseContent),
    copy: copyText,
    hookLines: hookLinesFor(prepared.hooks, facts.key, change.path),
    hookFolderLines: hookFolderLines(prepared.context.realFiles, change.path, prepared.hooks),
  };
  const riskyLines = capLines(flags.flatMap((flag) => riskyLinesFor(flag, input)));
  const collidesWith = block === "name-collision" ? collisionPartner(change, prepared) : undefined;
  return { path: change.path, block, flags, riskyLines, collidesWith, media: facts.media };
}

/**
 * Applies both §15.9.2 tables to a change set (or, at apply, to the final selection) against the
 * merged tree. One verdict per change, in input order.
 */
export function classifyChanges(changes: readonly FlagChange[], context: FlagContext): readonly FlagVerdict[] {
  const platform = context.platform ?? process.platform;
  const tree = buildMergedTree(context.realListing, changes, platform);
  const hooks = hookModel(context.realFiles, platform);
  const prepared: Prepared = {
    tree,
    gitLike: gitLikeFolders(tree),
    hooks,
    hasStart: hasStartScript(context.realFiles.packageJson),
    realSpellings: new Set(context.realListing.map((entry) => rawSegments(entry.path).join("/"))),
    context,
    platform,
  };
  return changes.map((change) => classifyOne(change, prepared));
}
