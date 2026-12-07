/** Reads a small project file that Full mode's closed grammar trusts (package.json, a Makefile, `.git` files). */
import { lstatSync, readFileSync } from "node:fs";

/** The largest file read: anything bigger counts as unreadable, so the command asks. */
export const MAX_SMALL_FILE_BYTES = 1024 * 1024;

/** A regular file's text, or undefined (missing, a link, a folder, too large, unreadable). */
export function readSmallFile(file: string, maxBytes: number = MAX_SMALL_FILE_BYTES): string | undefined {
  try {
    const stats = lstatSync(file);
    return stats.isFile() && stats.size <= maxBytes ? readFileSync(file, "utf8") : undefined;
  } catch {
    return undefined;
  }
}
