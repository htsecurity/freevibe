/**
 * F18 (web spec §10.1, Q10): homes created by older versions may have wider modes. `serve` and `start`
 * clear every group and other permission bit on the freevibe home and on each entry directly in it
 * (0755 → 0700, 0644 → 0600; a 0400 file stays 0400). Entries deeper down are not visited: the
 * folders above them are 0700 after this, and copies under sandboxes/ keep their own modes. Every
 * entry is opened without following a link and changed through its handle, so a link is never
 * followed; links are left as they are and reported. Entries another user owns are not touched.
 */
import { constants } from "node:fs";
import { lstat, open, readdir } from "node:fs/promises";
import { join } from "node:path";

export interface TightenReport {
  /** Paths whose mode changed. */
  readonly tightened: readonly string[];
  /** Links found (the home itself or an entry in it), left alone. */
  readonly links: readonly string[];
}

const GROUP_OTHER = 0o077;
const OPEN_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

type Outcome = "tightened" | "link" | "kept";

async function tightenOne(path: string): Promise<Outcome> {
  const info = await lstat(path).catch(() => undefined);
  if (!info) return "kept";
  if (info.isSymbolicLink()) return "link";
  if (!info.isFile() && !info.isDirectory()) return "kept";
  const handle = await open(path, OPEN_FLAGS).catch(() => undefined);
  if (!handle) return "kept";
  try {
    const current = await handle.stat();
    if (current.uid !== process.getuid?.() || (current.mode & GROUP_OTHER) === 0) return "kept";
    await handle.chmod(current.mode & 0o7777 & ~GROUP_OTHER);
    return "tightened";
  } finally {
    await handle.close();
  }
}

/** Re-tightens `home` and its direct entries. A missing home is a no-op; a linked home is reported only. */
export async function tightenHome(home: string): Promise<TightenReport> {
  if (process.platform === "win32") return { tightened: [], links: [] };
  const top = await tightenOne(home);
  if (top === "link") return { tightened: [], links: [home] };
  const names = await readdir(home).catch(() => [] as string[]);
  const entries = await Promise.all(names.map(async (name) => {
    const path = join(home, name);
    return { path, outcome: await tightenOne(path) };
  }));
  const all = [{ path: home, outcome: top }, ...entries];
  return {
    tightened: all.filter(({ outcome }) => outcome === "tightened").map(({ path }) => path),
    links: all.filter(({ outcome }) => outcome === "link").map(({ path }) => path),
  };
}
