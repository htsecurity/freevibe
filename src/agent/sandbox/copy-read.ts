/**
 * Reading a file of the sandbox copy on the host (web spec §7.5 step 5, S1 review R1-01 and R2-01). The
 * copy is shared with the VM, so a process still running there can swap one of its folders for a symlink
 * to a host folder at any moment. Node has no openat, so a path walk cannot be made atomic: the primary
 * control is that callers read the copy only while nothing in the VM can write it (manager.ts applies
 * inside the executor's whileQuiescent hold). This file is defence in depth: every component under the
 * realpath'd root is lstat'ed (no link anywhere, folders then a regular file), the file is opened
 * O_NOFOLLOW, the open handle must be the very file the walk ended on (same dev and inode), and after the
 * open every component is lstat'ed again and must still be the same folder or file. A swap left in place
 * anywhere in the walk is refused; a writer that swaps in and back out between each of these lstat calls
 * still passes, which is why the quiescence hold is required.
 */
import { constants, type BigIntStats } from "node:fs";
import { lstat, open } from "node:fs/promises";
import path from "node:path";
import { isWorkspaceRelativePath } from "./workspace/safe-fs.js";

const READ_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

export interface TreeReadOptions {
  readonly maxBytes: number;
  /** Test seam: runs after the walk and before the open (the race window). */
  readonly beforeOpen?: (relativePath: string) => Promise<void>;
}

/** The lstat of every component when each is a real folder and the last a regular file. */
async function walkNoLinks(realRoot: string, parts: readonly string[]): Promise<readonly BigIntStats[] | undefined> {
  let current = realRoot;
  const chain: BigIntStats[] = [];
  for (const [index, part] of parts.entries()) {
    current = path.join(current, part);
    const info = await lstat(current, { bigint: true }).catch(() => undefined);
    const isLast = index === parts.length - 1;
    if (!info || info.isSymbolicLink() || (isLast ? !info.isFile() : !info.isDirectory())) return undefined;
    chain.push(info);
  }
  return chain;
}

const sameObject = (a: BigIntStats, b: BigIntStats | undefined): boolean => b !== undefined && a.dev === b.dev && a.ino === b.ino;

/** Both walks went through the same folders to the same file. */
const sameChain = (first: readonly BigIntStats[], second: readonly BigIntStats[]): boolean =>
  first.length === second.length && first.every((info, index) => sameObject(info, second[index]));

/**
 * The bytes of `relativePath` (`/` separators) under the real `realRoot`, read once from a handle that is
 * proven to be the walked file; `undefined` when any component is a link or not what it should be, the
 * file changed identity before the open, any component changed between the two walks, or it is larger
 * than `maxBytes`.
 */
export async function readTreeFileNoFollow(realRoot: string, relativePath: string, options: TreeReadOptions): Promise<Buffer | undefined> {
  if (!isWorkspaceRelativePath(relativePath)) return undefined;
  const parts = relativePath.split("/");
  const walked = await walkNoLinks(realRoot, parts);
  const last = walked?.at(-1);
  if (!walked || !last || last.size > BigInt(options.maxBytes)) return undefined;
  await options.beforeOpen?.(relativePath);
  const handle = await open(path.join(realRoot, ...parts), READ_FLAGS).catch(() => undefined);
  if (!handle) return undefined;
  try {
    const info = await handle.stat({ bigint: true });
    if (!info.isFile() || !sameObject(info, last) || info.size > BigInt(options.maxBytes)) return undefined;
    const again = await walkNoLinks(realRoot, parts);
    if (!again || !sameChain(walked, again)) return undefined;
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}
