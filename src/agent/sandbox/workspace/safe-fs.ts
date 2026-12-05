import { randomBytes } from "node:crypto";
import { constants, type BigIntStats } from "node:fs";
import { lstat, open, rename, rm, unlink } from "node:fs/promises";
import path from "node:path";
import { confirmParentInside, inputRejection, projectRoot } from "../../fs/confine.js";
import { isNotFound } from "../../../lib/fsx.js";

export interface QuiescentAccess {
  /** Caller proves that no sandbox container can concurrently change this tree. */
  readonly quiescent: () => boolean;
}

export interface SafeReadOptions extends QuiescentAccess {
  readonly maxBytes: number;
}

export interface SafeWriteOptions extends QuiescentAccess {
  readonly mode?: number;
}

export function requireQuiescent({ quiescent }: QuiescentAccess): void {
  if (!quiescent()) throw new Error("Sandbox workspace is not quiescent.");
}

export function isWorkspaceRelativePath(relativePath: string): boolean {
  return !/[\\\0]/.test(relativePath) && !path.isAbsolute(relativePath) &&
    inputRejection(relativePath) === undefined &&
    relativePath.split("/").every((part) => part !== "" && part !== "." && part !== "..");
}

export async function lstatIfPresent(file: string): Promise<BigIntStats | undefined> {
  try {
    return await lstat(file, { bigint: true });
  } catch (error) {
    if (isNotFound(error)) return undefined;
    throw error;
  }
}

/** Keeps the final component unresolved so reads cannot silently follow a link. */
async function confinedFile(root: string, relativePath: string, options: QuiescentAccess): Promise<string> {
  requireQuiescent(options);
  if (!isWorkspaceRelativePath(relativePath)) throw new Error("Invalid workspace-relative file path.");
  if (!(await lstat(root)).isDirectory()) throw new Error("Workspace root must be a real directory.");
  const realRoot = await projectRoot(root);
  const file = path.join(realRoot, ...relativePath.split("/"));
  if (!(await confirmParentInside(realRoot, file))) throw new Error("Workspace file requires a confined, real parent directory.");
  requireQuiescent(options);
  return file;
}

export function sameRegularFile(before: BigIntStats, after: BigIntStats): boolean {
  return before.isFile() && after.isFile() && before.nlink === 1n && after.nlink === 1n &&
    before.dev === after.dev && before.ino === after.ino && before.size === after.size &&
    before.mode === after.mode && before.mtimeNs === after.mtimeNs && before.ctimeNs === after.ctimeNs;
}

const READ_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

/** A bounded read of one stable, singly linked regular file, optionally checked against walk metadata. */
export async function readWorkspaceRegularFile(
  root: string,
  relativePath: string,
  options: SafeReadOptions,
  expected?: BigIntStats,
): Promise<{ readonly bytes: Buffer; readonly info: BigIntStats }> {
  const file = await confinedFile(root, relativePath, options);
  const before = await lstat(file, { bigint: true });
  if (!sameRegularFile(before, expected ?? before)) throw new Error("Workspace file is not a stable regular file.");
  if (!Number.isSafeInteger(options.maxBytes) || options.maxBytes < 0 || before.size > BigInt(options.maxBytes)) {
    throw new Error("Workspace file exceeds the read limit.");
  }
  requireQuiescent(options);
  const handle = await open(file, READ_FLAGS);
  try {
    if (!sameRegularFile(before, await handle.stat({ bigint: true })) ||
        !sameRegularFile(before, await lstat(file, { bigint: true }))) {
      throw new Error("Workspace file changed before reading.");
    }
    requireQuiescent(options);
    // Reserve one byte to detect growth without following an unbounded stream.
    const buffer = Buffer.allocUnsafe(Number(before.size) + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    if (BigInt(offset) !== before.size || !sameRegularFile(before, await handle.stat({ bigint: true }))) {
      throw new Error("Workspace file changed while reading.");
    }
    requireQuiescent(options);
    return { bytes: buffer.subarray(0, offset), info: before };
  } finally {
    await handle.close();
  }
}

export async function safeReadFile(root: string, relativePath: string, options: SafeReadOptions): Promise<Buffer> {
  return (await readWorkspaceRegularFile(root, relativePath, options)).bytes;
}

/** Publishes a new inode in the same folder and never writes through an existing name. */
export async function safeWriteFile(
  root: string,
  relativePath: string,
  bytes: string | Uint8Array,
  options: SafeWriteOptions,
): Promise<void> {
  const file = await confinedFile(root, relativePath, options);
  const previous = await lstatIfPresent(file);
  if (previous !== undefined && !sameRegularFile(previous, previous)) throw new Error("Workspace write requires a regular target.");
  const temporary = path.join(path.dirname(file), `.fv-${randomBytes(12).toString("hex")}.tmp`);
  const mode = (options.mode ?? 0o600) & 0o777;
  const handle = await open(temporary, "wx", mode);
  try {
    try {
      await handle.writeFile(bytes);
      if (process.platform !== "win32") await handle.chmod(mode);
      await handle.sync();
    } finally {
      await handle.close();
    }
    const confirmed = await confinedFile(root, relativePath, options);
    const current = await lstatIfPresent(confirmed);
    if (confirmed !== file || (previous === undefined ? current !== undefined : current === undefined || !sameRegularFile(previous, current))) {
      throw new Error("Workspace file changed before writing.");
    }
    requireQuiescent(options);
    await rename(temporary, file);
  } finally {
    await rm(temporary, { force: true });
  }
}

/** Unlinks just the entry, even when the final component is a symlink. */
export async function safeUnlink(root: string, relativePath: string, options: QuiescentAccess): Promise<void> {
  const file = await confinedFile(root, relativePath, options);
  requireQuiescent(options);
  await unlink(file);
}
