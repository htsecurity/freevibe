/**
 * Copies the user's project for the arena. The walk is the sandbox's own (sandbox/workspace/inventory.ts:
 * .gitignore, .git, node_modules, the deny list, build output, symlinks and hard links left out, the same
 * size limits); the source is read once, with the sandbox's hardened reader, into a private starting
 * snapshot, and every lane copy is cloned from that snapshot. The source project is only ever read.
 */
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { projectRoot as realDirectory } from "../agent/fs/confine.js";
import { CopyRefused, projectInventory } from "../agent/sandbox/workspace/inventory.js";
import { MAX_COPY_FILE_BYTES } from "../agent/sandbox/workspace/manifest.js";
import { readWorkspaceRegularFile } from "../agent/sandbox/workspace/safe-fs.js";

export interface SnapshotFile {
  readonly sha256: string;
  readonly mode: number;
  readonly size: number;
}

/** Copy-relative path (`/` separators) → what the file held when the lanes started. */
export type ProjectSnapshot = ReadonlyMap<string, SnapshotFile>;

export type SnapshotResult =
  | { readonly ok: true; readonly files: ProjectSnapshot }
  | { readonly ok: false; readonly reason: "too-large" | "changed" | "unreadable" };

const sourceRead = { quiescent: () => true, maxBytes: MAX_COPY_FILE_BYTES };

export function sha256(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** The source's permissions, never wider: owner read/write always, group/other read and execute only if the source had them, no group/other write. */
const copyMode = (mode: number): number => (mode & 0o755) | 0o600;

async function writeNew(root: string, relative: string, bytes: Buffer, mode: number): Promise<void> {
  const target = path.join(root, ...relative.split("/"));
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, bytes, { flag: "wx", mode });
}

/** Reads `source` (a real project folder) into the empty folder `dest` and returns what it copied. */
export async function snapshotProject(source: string, dest: string): Promise<SnapshotResult> {
  await mkdir(dest, { recursive: true, mode: 0o700 });
  try {
    const project = await realDirectory(source);
    const inventory = await projectInventory(project);
    const files = new Map<string, SnapshotFile>();
    for (const file of inventory.files) {
      const { bytes, info } = await readWorkspaceRegularFile(project, file.path, sourceRead, file.info);
      const mode = copyMode(Number(info.mode));
      await writeNew(dest, file.path, bytes, mode);
      files.set(file.path, { sha256: sha256(bytes), mode, size: bytes.length });
    }
    return { ok: true, files };
  } catch (error) {
    if (error instanceof CopyRefused) return { ok: false, reason: error.failure.kind === "copy-too-large" ? "too-large" : "unreadable" };
    return { ok: false, reason: error instanceof Error && /changed/iu.test(error.message) ? "changed" : "unreadable" };
  }
}

/** Clones the snapshot folder `base` into the new folder `dest` (which must not exist yet). */
export async function cloneSnapshot(base: string, files: ProjectSnapshot, dest: string): Promise<void> {
  await mkdir(dest, { recursive: false });
  for (const [relative] of files) {
    const parts = relative.split("/");
    const target = path.join(dest, ...parts);
    await mkdir(path.dirname(target), { recursive: true });
    await copyFile(path.join(base, ...parts), target, constants.COPYFILE_EXCL);
  }
}
