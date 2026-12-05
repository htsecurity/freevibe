/**
 * Deny list (spec §4.5, T2): always denied, in every mode, never asked. Names are folded before they
 * are compared (case, Unicode look-alikes, invisible characters, Windows trailing dots and spaces), so
 * the match over-matches on purpose: over-matching only protects more.
 *
 * Name rules are pure (`deniedByName`) so walkers (`list_files`, `grep`) and the command classifier can
 * use them without the file system. `checkDenied` adds the realpath rules: the freevibe home, the
 * sandboxes folder, the work root (A13.3, A13.8) and the hard-link inode check (§4.4).
 */
import { readdirSync, type Dirent } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import type { Localized } from "../../catalog/schema.js";
import { freevibePaths, freevibeWorkRoot } from "../../lib/paths.js";
import { canonicalPath, isInsideRoot } from "./confine.js";

export type DenyRule =
  | "env-file"
  | "key-file"
  | "credential-file"
  | "secret-folder"
  | "docker-config"
  | "git"
  | "freevibe-home"
  | "sandboxes"
  | "work-root"
  | "hard-link";

/** What a tool returns to the model for a denied path (§4.5). */
export const PROTECTED_FILE_RESULT = "This file is protected by freevibe and is never sent to the AI. Tell the user what to put in it.";

/** The tag `list_files` shows next to a denied entry, with no content. */
export const PROTECTED_TAG: Localized = { es: "(protegido)", en: "(protected)" };

/* ───────────────────────── Names ───────────────────────── */

const DEFAULT_IGNORABLE = /\p{Default_Ignorable_Code_Point}/gu;
const TRAILING_DOTS_SPACES = /[. ]+$/;
const SEPARATORS = /[\\/]/;

/**
 * One path component, folded: NFKC, invisible characters removed, case folded, NFKC again, trailing
 * dots and spaces removed (Windows ignores them; elsewhere this only over-matches). Same steps as the
 * sandbox's canonical() (§15.9.3).
 */
export function foldName(segment: string): string {
  if (segment === "." || segment === "..") return segment;
  const folded = segment.normalize("NFKC").replace(DEFAULT_IGNORABLE, "").toUpperCase().toLowerCase().normalize("NFKC");
  return folded.replace(TRAILING_DOTS_SPACES, "");
}

const ENV_EXAMPLES = new Set([".env.example", ".env.sample", ".env.template", ".env.dist"]);
const KEY_PREFIXES = ["id_rsa", "id_ed25519", "id_ecdsa"];
const KEY_SUFFIXES = [".pem", ".key", ".p12", ".pfx"];
const CREDENTIAL_FILES = new Set([".npmrc", ".pypirc", ".netrc", ".git-credentials"]);
const SECRET_FOLDERS = new Set([".ssh", ".aws", ".gnupg", ".kube"]);

/** `.env`, `.env.*`, `*.env` (keys.env included), except the example variants. Takes a folded name. */
export function isEnvFileName(folded: string): boolean {
  if (ENV_EXAMPLES.has(folded)) return false;
  return folded === ".env" || folded.startsWith(".env.") || folded.endsWith(".env");
}

function basenameRule(name: string): DenyRule | undefined {
  if (isEnvFileName(name)) return "env-file";
  if (KEY_PREFIXES.some((prefix) => name.startsWith(prefix)) || KEY_SUFFIXES.some((suffix) => name.endsWith(suffix))) return "key-file";
  if (CREDENTIAL_FILES.has(name)) return "credential-file";
  return undefined;
}

/**
 * Pure name rules over a relative or absolute path (either separator). Folder rules (`.git`, `.ssh`,
 * `.aws`, `.gnupg`, `.kube`, `.docker/config.json`) apply to every segment; file rules to the last one.
 */
export function deniedByName(p: string): DenyRule | undefined {
  const segments = p.split(SEPARATORS).filter((part) => part.length > 0).map(foldName);
  for (const [i, segment] of segments.entries()) {
    if (segment === ".git") return "git";
    if (SECRET_FOLDERS.has(segment)) return "secret-folder";
    if (segment === ".docker" && segments[i + 1] === "config.json") return "docker-config";
  }
  const last = segments[segments.length - 1];
  return last === undefined ? undefined : basenameRule(last);
}

/* ───────────────────────── Context: home, work root, inodes ───────────────────────── */

export interface DenyContext {
  /** The folder the tools are confined to (realpath). */
  readonly root: string;
  /** freevibeHome(), sandboxes and work root, each in its canonical (realpath'd) and its plain spelling. */
  readonly home: readonly string[];
  readonly sandboxes: readonly string[];
  readonly workRoot: readonly string[];
  /** `dev:ino` of keys.env, config.json, app.json, the usage files and the project's .env* files, at start. */
  readonly protectedInodes: ReadonlySet<string>;
  /**
   * The same files by path, re-statted by `checkDenied` whenever the target has more than one link:
   * keys.env and config.json are saved atomically (new inode each time) and may appear mid-session.
   */
  readonly protectedFiles: readonly string[];
  /** The usage folder, listed again on the same occasions (one file per day). */
  readonly usageDir: string;
}

interface FileId {
  readonly key: string;
  readonly links: bigint;
}

const inodeKey = (dev: bigint, ino: bigint): string => `${dev}:${ino}`;

async function fileId(file: string): Promise<FileId | undefined> {
  try {
    const info = await stat(file, { bigint: true });
    return info.isFile() ? { key: inodeKey(info.dev, info.ino), links: info.nlink } : undefined;
  } catch {
    return undefined;
  }
}

async function inodesOf(files: readonly string[]): Promise<readonly string[]> {
  const ids = await Promise.all(files.map(fileId));
  return ids.flatMap((id) => (id === undefined ? [] : [id.key]));
}

async function usageFiles(usageDir: string): Promise<string[]> {
  try {
    const entries = await readdir(usageDir);
    return entries.map((name) => path.join(usageDir, name));
  } catch {
    return [];
  }
}

async function spellings(folder: string | undefined): Promise<readonly string[]> {
  if (folder === undefined) return [];
  const plain = path.resolve(folder);
  const canonical = await canonicalPath(plain);
  return canonical === plain ? [plain] : [canonical, plain];
}

function workRootOrUndefined(): string | undefined {
  try {
    return freevibeWorkRoot();
  } catch {
    return undefined; // FREEVIBE_HOME is a filesystem root: there is no work root, and home already covers everything.
  }
}

/** Built once per session. Records the inodes the hard-link defence compares against (§4.4). */
export async function createDenyContext(root: string): Promise<DenyContext> {
  const paths = freevibePaths();
  const protectedFiles = [paths.keys, paths.config, paths.appState, paths.usage, ...scanProjectEnvFiles(root).files];
  return {
    root,
    home: await spellings(paths.home),
    sandboxes: await spellings(paths.sandboxes),
    workRoot: await spellings(workRootOrUndefined()),
    protectedInodes: new Set(await inodesOf([...protectedFiles, ...(await usageFiles(paths.usageDir))])),
    protectedFiles,
    usageDir: paths.usageDir,
  };
}

const insideAny = (folders: readonly string[], target: string): boolean => folders.some((folder) => isInsideRoot(folder, target));

function locationRule(context: DenyContext, target: string): DenyRule | undefined {
  if (insideAny(context.sandboxes, target)) return "sandboxes";
  if (insideAny(context.home, target)) return "freevibe-home";
  if (!insideAny(context.workRoot, target)) return undefined;
  // A sandbox session's root is its copy under the work root: its own files are allowed, nothing else there.
  const rootIsCopy = insideAny(context.workRoot, context.root);
  return rootIsCopy && isInsideRoot(context.root, target) ? undefined : "work-root";
}

/**
 * Hard-link defence (§4.4). The start snapshot catches a link to an inode that has since been replaced
 * (it still holds the old keys). A target with more than one link is also compared with the files as
 * they are now, which catches keys.env or config.json saved or created after the start. A file with a
 * single link cannot be a second name for anything, so ordinary reads cost one stat.
 */
async function isProtectedInode(context: DenyContext, real: string): Promise<boolean> {
  const target = await fileId(real);
  if (target === undefined) return false;
  if (context.protectedInodes.has(target.key)) return true;
  if (target.links < 2n) return false;
  const now = await inodesOf([...context.protectedFiles, ...(await usageFiles(context.usageDir))]);
  return now.includes(target.key);
}

/**
 * The full check for one path: name rules on the whole realpath and on the whole requested spelling
 * (so a root inside `.git`, `.ssh`, `.aws`, `.gnupg` or `.kube` denies everything, §4.5), the location
 * rules on both, and the hard-link inode check on the realpath. `undefined` means allowed.
 * Pass a `ConfinedPath` from `confinePath`.
 */
export async function checkDenied(
  context: DenyContext,
  target: { readonly real: string; readonly requested?: string },
): Promise<DenyRule | undefined> {
  const spelled = target.requested === undefined ? [target.real] : [target.real, target.requested];
  for (const candidate of spelled) {
    const rule = deniedByName(candidate) ?? locationRule(context, candidate);
    if (rule !== undefined) return rule;
  }
  return (await isProtectedInode(context, target.real)) ? "hard-link" : undefined;
}

/* ───────────────────────── The project's .env* files ───────────────────────── */

/** Folders never searched for .env* files (the same heavy folders grep skips, §4.7). */
const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", ".next", "coverage", ".venv", "__pycache__"]);
/** The root is depth 0; apps/web/.env is in a depth-2 folder. Folders down to this depth are read. */
export const ENV_SCAN_DEPTH = 6;
/** At most this many folders are read in all (breadth-first, so the shallow ones come first). */
export const ENV_SCAN_MAX_DIRS = 2_000;

export interface EnvFileScan {
  /** Absolute paths of regular .env* files (examples excluded). Symlinks are never followed. */
  readonly files: readonly string[];
  /** Every folder read, so callers can notice new files through the folder's mtime. */
  readonly dirs: readonly string[];
}

function readDirents(dir: string): Dirent[] | undefined {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch {
    return undefined;
  }
}

function descends(entry: Dirent, depth: number): boolean {
  if (!entry.isDirectory() || depth >= ENV_SCAN_DEPTH) return false;
  const name = foldName(entry.name);
  return !SKIP_DIRS.has(name) && deniedByName(name) === undefined;
}

/** The regular .env* files directly inside one folder (no descent, symlinks never followed). */
export function envFilesIn(dir: string): readonly string[] {
  return (readDirents(dir) ?? []).filter((entry) => entry.isFile() && isEnvFileName(foldName(entry.name))).map((entry) => path.join(dir, entry.name));
}

/**
 * Finds the project's own .env* files (§4.6 command set; §4.4 inode check): breadth-first from the
 * root, at most ENV_SCAN_DEPTH folders down and ENV_SCAN_MAX_DIRS folders in all, never through a
 * symlink. Synchronous because the command-output redactor re-checks it on the spot. The arrays are
 * local and built in place (an index-based queue keeps a 2,000-folder scan linear).
 */
export function scanProjectEnvFiles(root: string): EnvFileScan {
  const files: string[] = [];
  const dirs: string[] = [];
  const queue: { readonly dir: string; readonly depth: number }[] = [{ dir: root, depth: 0 }];
  for (let next = 0; next < queue.length && dirs.length < ENV_SCAN_MAX_DIRS; next += 1) {
    const item = queue[next];
    if (item === undefined) break;
    const { dir, depth } = item;
    const entries = readDirents(dir);
    if (entries === undefined) continue;
    dirs.push(dir);
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isFile() && isEnvFileName(foldName(entry.name))) files.push(full);
      else if (descends(entry, depth)) queue.push({ dir: full, depth: depth + 1 });
    }
  }
  return { files, dirs };
}
