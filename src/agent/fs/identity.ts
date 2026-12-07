/**
 * When two bigint stats show the same file (A13.3): the same dev and ino, where the volume gives files
 * an id. A volume that reports ino 0 for every file (seen on some network and virtual drives; which
 * Windows volumes do is not verified here) gives nothing to tell a file from one renamed over it: size
 * and times do not help, since coarse times (FAT's 2 s) and a same-length file match them without any
 * forging. So ino 0 is never "the same file": fail closed, callers refuse. Always bigint stats: a 64-bit
 * NTFS file id does not fit a number.
 */
import type { BigIntStats } from "node:fs";

/** What the identity check reads from two bigint stats (fs.BigIntStats has all of it). */
export type FileIdentity = Pick<BigIntStats, "dev" | "ino">;

/** Whether a stat carries a file id the identity check can trust. */
export const hasFileId = (info: FileIdentity): boolean => info.ino !== 0n;

export function sameFileIdentity(a: FileIdentity, b: FileIdentity): boolean {
  return hasFileId(a) && a.dev === b.dev && a.ino === b.ino;
}
