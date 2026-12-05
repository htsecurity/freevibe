import { chmod, lstat, readlink, realpath, stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { tr } from "../lib/lang.js";
import { backupFile, isNotFound, readTextIfExists, writeFileAtomic } from "../lib/fsx.js";
import type { PlannedFile } from "./types.js";

export const SECRET_FILE_MODE = 0o600;
export const PLAIN_FILE_MODE = 0o644;

/**
 * `writtenTo` is set when the planned path is a symlink: the file it points to was written, the link kept.
 * `tightenedFrom` is the old mode when a file that holds the token was readable by other users.
 */
export type FileOutcome =
  | { path: string; result: "unchanged" }
  | { path: string; result: "created"; mode: number; writtenTo?: string }
  | { path: string; result: "updated"; backup: string | undefined; mode: number; writtenTo?: string; tightenedFrom?: number };

export function isUnchanged(file: PlannedFile): boolean {
  return file.before !== undefined && file.before === file.after;
}

/** The file changed on disk after it was planned (the user or the tool itself edited it while we waited). */
export class ConfigChangedError extends Error {
  constructor(readonly path: string) {
    super(
      tr({
        en: `${path} changed while freevibe was waiting for your answer. Nothing was written; run the command again.`,
        es: `${path} ha cambiado mientras freevibe esperaba tu respuesta. No se ha escrito nada; vuelve a ejecutar el comando.`,
      }),
    );
    this.name = "ConfigChangedError";
  }
}

/** Links followed at most (a loop makes realpath fail with ELOOP first). */
const MAX_LINK_HOPS = 40;
/** Permission bits for the group and for other users. */
const SHARED_BITS = 0o077;

async function currentMode(path: string): Promise<number | undefined> {
  try {
    return (await stat(path)).mode & 0o777;
  } catch (error: unknown) {
    if (isNotFound(error)) return undefined;
    throw error;
  }
}

async function isSymlink(path: string): Promise<boolean> {
  try {
    return (await lstat(path)).isSymbolicLink();
  } catch (error: unknown) {
    if (isNotFound(error)) return false;
    throw error;
  }
}

/**
 * Where to write `path`: the path itself, or for a symlinked config (dotfiles managed with stow, chezmoi or git)
 * the file the link points to, so the link survives. A link whose target does not exist yet is followed too.
 */
async function writeTarget(path: string, hops = 0): Promise<string> {
  if (!(await isSymlink(path))) return path;
  try {
    return await realpath(path);
  } catch (error: unknown) {
    if (!isNotFound(error) || hops >= MAX_LINK_HOPS) throw error;
  }
  const next = resolve(await realpath(dirname(path)), await readlink(path));
  return writeTarget(next, hops + 1);
}

/**
 * The token must not stay readable by other users: drop the group and other bits. Windows has no such bits
 * (every writable file reports 666 and chmod only toggles read-only), so the mode is left as it is there.
 */
function privateMode(mode: number, sensitive: boolean): number {
  return sensitive && process.platform !== "win32" ? mode & ~SHARED_BITS : mode;
}

/**
 * Writes one planned file. Unchanged files are left alone (no backup); changed files are backed up first
 * (next to the planned path) and keep their mode, minus group and other access when they hold the token;
 * new files get 0600 when they hold the token.
 */
export async function applyFile(file: PlannedFile, now: Date = new Date()): Promise<FileOutcome> {
  if (isUnchanged(file)) return { path: file.path, result: "unchanged" };
  const target = await writeTarget(file.path);
  const linked = target === file.path ? {} : { writtenTo: target };
  const existingMode = await currentMode(target);
  if (existingMode === undefined) {
    const mode = file.sensitive ? SECRET_FILE_MODE : PLAIN_FILE_MODE;
    await writeFileAtomic(target, file.after, mode);
    return { path: file.path, result: "created", mode, ...linked };
  }
  const mode = privateMode(existingMode, file.sensitive);
  const tightened = mode === existingMode ? {} : { tightenedFrom: existingMode };
  // copyFile follows the link, so the backup holds the real content and sits where the user looks for it.
  const backup = await backupFile(file.path, now);
  // The old content may hold the token too: the backup gets the same private mode.
  if (backup !== undefined && mode !== existingMode) await chmod(backup, mode);
  await writeFileAtomic(target, file.after, mode);
  return { path: file.path, result: "updated", backup, mode, ...linked, ...tightened };
}

/** Stops before writing anything when a file no longer holds what the plan was made from. */
export async function assertUnchangedSincePlan(files: readonly PlannedFile[]): Promise<void> {
  for (const file of files) {
    if (isUnchanged(file)) continue;
    if ((await readTextIfExists(file.path)) !== file.before) throw new ConfigChangedError(file.path);
  }
}

export async function applyFiles(files: readonly PlannedFile[], now: Date = new Date()): Promise<FileOutcome[]> {
  await assertUnchangedSincePlan(files);
  const outcomes: FileOutcome[] = [];
  for (const file of files) outcomes.push(await applyFile(file, now));
  return outcomes;
}
