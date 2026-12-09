/**
 * A stat-only fingerprint of a project tree (web spec §1.4, unpark check): relative path, type, size and
 * mtime of every entry, skipping the copy's TREE_SKIP_DIRS, never following links and never running a
 * command (no `git status`, which could start a hook from an AI-written config). Capped by entries and
 * time; a capped walk is incomplete and never equals anything, so it always counts as changed.
 */
import { createHash } from "node:crypto";
import type { Stats } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import path from "node:path";
import { TREE_SKIP_DIRS } from "./tree-skip.js";

export const FINGERPRINT_MAX_ENTRIES = 50_000;
export const FINGERPRINT_MAX_MS = 2_000;

export interface TreeFingerprint {
  /** False when the walk hit a cap or could not read the root. */
  readonly complete: boolean;
  readonly entries: number;
  readonly digest: string;
}

export interface FingerprintOptions {
  readonly maxEntries?: number;
  readonly maxMs?: number;
  readonly clock?: () => number;
}

function typeOf(info: Stats): string {
  if (info.isSymbolicLink()) return "l";
  if (info.isDirectory()) return "d";
  return info.isFile() ? "f" : "o";
}

/** Fingerprints `root` (its entries, in sorted order). */
export async function treeFingerprint(root: string, options: FingerprintOptions = {}): Promise<TreeFingerprint> {
  const clock = options.clock ?? Date.now;
  const maxEntries = options.maxEntries ?? FINGERPRINT_MAX_ENTRIES;
  const deadline = clock() + (options.maxMs ?? FINGERPRINT_MAX_MS);
  const hash = createHash("sha256");
  const pending: string[] = [""];
  let entries = 0;
  while (pending.length > 0) {
    const rel = pending.pop() ?? "";
    const names = await readdir(path.join(root, rel)).catch(() => undefined);
    if (names === undefined) {
      if (rel === "") return { complete: false, entries, digest: "" };
      continue;
    }
    const folders: string[] = [];
    for (const name of [...names].sort()) {
      if (TREE_SKIP_DIRS.has(name)) continue;
      const child = rel ? `${rel}/${name}` : name;
      const info = await lstat(path.join(root, child)).catch(() => undefined);
      if (!info) continue;
      entries += 1;
      if (entries > maxEntries || clock() > deadline) return { complete: false, entries, digest: "" };
      hash.update(`${child}\0${typeOf(info)}\0${info.size}\0${info.mtimeMs}\n`);
      if (info.isDirectory()) folders.push(child);
    }
    pending.push(...folders.reverse());
  }
  return { complete: true, entries, digest: hash.digest("hex") };
}

/** Equal only when both walks finished and saw the same entries. */
export function sameFingerprint(a: TreeFingerprint, b: TreeFingerprint): boolean {
  return a.complete && b.complete && a.digest === b.digest;
}
