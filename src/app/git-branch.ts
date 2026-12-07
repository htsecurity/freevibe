import { constants } from "node:fs";
import { open, stat } from "node:fs/promises";
import path from "node:path";

/** HEAD and a `.git` pointer file are tiny; never read more than this, and refuse anything larger. */
export const MAX_HEAD_BYTES = 4_096;
/** The welcome card never waits longer than this for the branch (a slow or network disk). */
const BRANCH_LOOKUP_TIMEOUT_MS = 250;
/** Non-blocking, so opening a FIFO returns at once instead of waiting for a writer. 0 where unsupported. */
const OPEN_FLAGS = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0);

/**
 * The text of a small regular file, read into a fixed buffer of at most MAX_HEAD_BYTES; undefined for
 * anything else. A crafted folder can point `.git` or HEAD at /dev/zero, a FIFO or a huge file: the
 * handle's own fstat decides (after symlinks), so none of them can block startup or fill memory.
 */
async function readSmallFile(file: string): Promise<string | undefined> {
  const handle = await open(file, OPEN_FLAGS);
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > MAX_HEAD_BYTES) return undefined;
    const buffer = Buffer.alloc(MAX_HEAD_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, MAX_HEAD_BYTES, 0);
    return buffer.toString("utf8", 0, bytesRead);
  } finally {
    await handle.close();
  }
}

/** `.git` is a folder in a normal clone and a `gitdir: <path>` file in a worktree or submodule. */
async function gitDir(root: string): Promise<string | undefined> {
  const dotGit = path.join(root, ".git");
  const info = await stat(dotGit).catch(() => undefined);
  if (!info) return undefined;
  if (info.isDirectory()) return dotGit;
  const pointer = /^gitdir:\s*(.+)$/mu.exec((await readSmallFile(dotGit)) ?? "")?.[1]?.trim();
  return pointer ? path.resolve(root, pointer) : undefined;
}

async function readBranch(root: string): Promise<string | undefined> {
  try {
    const dir = await gitDir(root);
    if (!dir) return undefined;
    const head = (await readSmallFile(path.join(dir, "HEAD"))) ?? "";
    return /^ref:\s*refs\/heads\/(\S+)\s*$/mu.exec(head)?.[1];
  } catch {
    return undefined;
  }
}

/** The promise's value, or undefined when it rejects or has not settled within `ms`. */
export async function within<T>(work: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), ms);
  });
  try {
    return await Promise.race([work.catch(() => undefined), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The checked-out branch of the repository at `root`, read from HEAD without running git; undefined
 * for a detached HEAD, a missing repository, any read error or a lookup slower than the timeout (the
 * welcome card then shows "git").
 */
export async function gitBranch(root: string | undefined, timeoutMs: number = BRANCH_LOOKUP_TIMEOUT_MS): Promise<string | undefined> {
  if (!root) return undefined;
  return within(readBranch(root), timeoutMs);
}
