/**
 * "Explorar" (web spec §6.1, SC-11, T-SEC-PATH): folders under the allowed roots (the home folder, and
 * `/Volumes` on macOS), addressed by opaque server tokens, never by paths in URLs. Folders only; hidden
 * ones behind a toggle; git repos marked; protected names (deny-by-name) shown without a token, so they
 * cannot be opened. A symlink is followed only when its target stays under an allowed root.
 */
import { randomBytes } from "node:crypto";
import { readdir, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { isInsideRoot } from "../agent/fs/confine.js";
import { deniedByName } from "../agent/fs/deny.js";
import type { FsBrowseEntry, FsBrowseResponse } from "./protocol.js";

export const BROWSE_MAX_ENTRIES = 500;
/** Tokens kept per process; the oldest are forgotten first (a stale token answers 404). */
export const BROWSE_MAX_TOKENS = 5_000;

export interface FolderBrowser {
  /** Lists the folder of `token` (the home folder without one); undefined for an unknown token. */
  list(token: string | undefined, hidden: boolean): Promise<FsBrowseResponse | undefined>;
  /** The realpath a token stands for (open by `browseToken`). */
  resolve(token: string): string | undefined;
}

export interface BrowserOptions {
  readonly home?: () => string;
  readonly extraRoots?: readonly string[];
}

/** `~/…` for folders under the home folder (what the user knows), else the path. */
export function displayFolder(folder: string, home: string = homedir()): string {
  if (folder === home) return "~";
  return isInsideRoot(home, folder) ? `~${path.sep}${path.relative(home, folder)}` : folder;
}

async function isGitRepo(folder: string): Promise<boolean> {
  try {
    await stat(path.join(folder, ".git"));
    return true;
  } catch {
    return false;
  }
}

/** The folder a directory entry stands for, if it is a folder that stays under an allowed root. */
async function folderOf(parent: string, name: string, roots: readonly string[]): Promise<string | undefined> {
  const full = path.join(parent, name);
  try {
    const real = await realpath(full);
    if (!roots.some((root) => isInsideRoot(root, real))) return undefined;
    return (await stat(real)).isDirectory() ? real : undefined;
  } catch {
    return undefined;
  }
}

export function createFolderBrowser(options: BrowserOptions = {}): FolderBrowser {
  let byToken = new Map<string, string>();
  let byPath = new Map<string, string>();
  const home = (): string => options.home?.() ?? homedir();
  const extra = options.extraRoots ?? (process.platform === "darwin" ? ["/Volumes"] : []);

  const roots = async (): Promise<readonly string[]> => {
    const found = await Promise.all([home(), ...extra].map((root) => realpath(root).catch(() => undefined)));
    return found.filter((root): root is string => root !== undefined);
  };
  const tokenFor = (folder: string): string => {
    const known = byPath.get(folder);
    if (known !== undefined) return known;
    const token = randomBytes(16).toString("base64url");
    const kept = [...byToken].slice(-(BROWSE_MAX_TOKENS - 1));
    byToken = new Map([...kept, [token, folder]]);
    byPath = new Map([...byToken].map(([key, value]) => [value, key]));
    return token;
  };

  const entryOf = async (parent: string, name: string, allowed: readonly string[]): Promise<FsBrowseEntry | undefined> => {
    const folder = await folderOf(parent, name, allowed);
    if (folder === undefined) return undefined;
    const isProtected = deniedByName(name) !== undefined || deniedByName(folder) !== undefined;
    return { name, token: isProtected ? null : tokenFor(folder), git: !isProtected && await isGitRepo(folder), protected: isProtected, hidden: name.startsWith(".") };
  };

  return {
    resolve: (token) => byToken.get(token),
    async list(token, hidden) {
      const allowed = await roots();
      const folder = token === undefined ? allowed[0] : byToken.get(token);
      if (folder === undefined || !allowed.some((root) => isInsideRoot(root, folder))) return undefined;
      const names = (await readdir(folder, { withFileTypes: true }).catch(() => []))
        .map((entry) => entry.name)
        .filter((name) => hidden || !name.startsWith("."))
        .sort((a, b) => a.localeCompare(b));
      const listed = await Promise.all(names.slice(0, BROWSE_MAX_ENTRIES).map((name) => entryOf(folder, name, allowed)));
      const parent = path.dirname(folder);
      const atRoot = allowed.includes(folder) || !allowed.some((root) => isInsideRoot(root, parent));
      return {
        token: tokenFor(folder),
        display: displayFolder(folder, allowed[0]),
        ...(atRoot ? {} : { parentToken: tokenFor(parent) }),
        entries: listed.filter((entry): entry is FsBrowseEntry => entry !== undefined),
        ...(names.length > BROWSE_MAX_ENTRIES ? { truncated: true as const } : {}),
      };
    },
  };
}
