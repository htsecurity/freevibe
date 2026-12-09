/**
 * The host side of applying the sandbox copy (web spec §7.5 step 5, security review F1). The copy holds
 * what the sandboxed (possibly prompt-injected) AI wrote, so a write into the real project must never
 * follow a symlink out of it: every component under the realpath'd root is lstat'ed, missing folders
 * are created one level at a time, and the file is published with a temp file opened
 * O_CREAT | O_EXCL | O_NOFOLLOW and then renamed over the destination (a rename replaces a link, it never
 * writes through it).
 */
import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, realpath, rename, rm } from "node:fs/promises";
import path from "node:path";
import { isNotFound } from "../../lib/fsx.js";
import { isInsideRoot } from "../fs/confine.js";
import { isWorkspaceRelativePath } from "./workspace/safe-fs.js";

/**
 * Why a write was refused. `real-path-symlink` and `special-file` are the classifier's own block reasons
 * (review/flags.ts BLOCK_LABELS), so the skip lines reuse their text.
 */
export type ProjectWriteRefusal = "real-path-symlink" | "special-file" | "invalid-path";

export type ProjectWriteResult = { readonly ok: true } | { readonly ok: false; readonly reason: ProjectWriteRefusal };

export interface ReplaceOptions {
  /** Test seam: the temp file's name (default: a random hidden name in the destination folder). */
  readonly tempName?: () => string;
}

const NO_FOLLOW = constants.O_NOFOLLOW ?? 0;
const TEMP_FLAGS = constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | NO_FOLLOW;
/** A new file gets the usual 0666 minus the umask, as writeFile did before. */
const NEW_FILE_MODE = 0o666;

const refused = (reason: ProjectWriteRefusal): ProjectWriteResult => ({ ok: false, reason });
const randomTempName = (): string => `.fv-apply-${randomBytes(12).toString("hex")}.tmp`;

/** `"dir"` when `full` is a real folder, `"missing"`, or the refusal it stands for (a link, anything else). */
async function folderState(full: string): Promise<"dir" | "missing" | ProjectWriteRefusal> {
  try {
    const info = await lstat(full);
    if (info.isSymbolicLink()) return "real-path-symlink";
    return info.isDirectory() ? "dir" : "special-file";
  } catch (error) {
    if (isNotFound(error)) return "missing";
    throw error;
  }
}

/** Walks (and creates) the folders of `parts` under `realRoot`, one level at a time; never through a link. */
async function ensureRealFolders(realRoot: string, parts: readonly string[]): Promise<string | ProjectWriteRefusal> {
  let current = realRoot;
  for (const part of parts) {
    current = path.join(current, part);
    let state = await folderState(current);
    if (state === "missing") {
      await mkdir(current).catch((error: unknown) => {
        if (!(error && typeof error === "object" && "code" in error && error.code === "EEXIST")) throw error;
      });
      // Re-check: something may have put a link here between the lstat and the mkdir.
      state = await folderState(current);
    }
    if (state !== "dir") return state === "missing" ? "special-file" : state;
  }
  return current;
}

/** The destination's mode to keep (an executable stays executable), `undefined` when it does not exist. */
async function destinationMode(dest: string): Promise<number | undefined | ProjectWriteRefusal> {
  try {
    const info = await lstat(dest);
    if (info.isSymbolicLink()) return "real-path-symlink";
    return info.isFile() ? info.mode & 0o777 : "special-file";
  } catch (error) {
    if (isNotFound(error)) return undefined;
    throw error;
  }
}

/**
 * Writes `bytes` at `relativePath` (`/` separators) under the real `realRoot`: refused when any component
 * below the root, the destination included, is a symlink or not what it should be, or when the real
 * parent folder is not inside the root. The bytes go to an exclusive, no-follow temp file in the same
 * folder, which is then renamed onto the destination. Throws only on I/O errors.
 */
export async function replaceFileNoFollow(
  realRoot: string,
  relativePath: string,
  bytes: Uint8Array,
  options: ReplaceOptions = {},
): Promise<ProjectWriteResult> {
  if (!isWorkspaceRelativePath(relativePath)) return refused("invalid-path");
  const parts = relativePath.split("/");
  const name = parts[parts.length - 1] ?? "";
  const folder = await ensureRealFolders(realRoot, parts.slice(0, -1));
  if (folder === "real-path-symlink" || folder === "special-file" || folder === "invalid-path") return refused(folder);
  if (!isInsideRoot(realRoot, await realpath(folder))) return refused("real-path-symlink");
  const dest = path.join(folder, name);
  const mode = await destinationMode(dest);
  if (typeof mode === "string") return refused(mode);
  const temp = path.join(folder, (options.tempName ?? randomTempName)());
  const handle = await open(temp, TEMP_FLAGS, mode ?? NEW_FILE_MODE);
  try {
    try {
      await handle.writeFile(bytes);
      if (mode !== undefined && process.platform !== "win32") await handle.chmod(mode);
    } finally {
      await handle.close();
    }
    await rename(temp, dest);
  } finally {
    await rm(temp, { force: true });
  }
  return { ok: true };
}
