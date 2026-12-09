import { homedir } from "node:os";
import path, { join, type PlatformPath } from "node:path";

export interface FreevibePaths {
  home: string;
  keys: string;
  config: string;
  /** Legacy single-file location passed to UsageStore; the event log lives in `usageDir`. */
  usage: string;
  /** Append-only usage event log, one `<UTC-YYYY-MM-DD>.jsonl` per day (spec §8.2). */
  usageDir: string;
  backups: string;
  pid: string;
  log: string;
  catalogOverride: string;
  /** App preferences: trusted folders, privacy acknowledgment, per-project model, settings. */
  appState: string;
  /** Agent sessions, one JSONL file per session (spec §9 /reanudar). */
  sessions: string;
  /** Per-turn backups of files the agent changed (spec §9 /deshacer). */
  undo: string;
  /** Input history per project (spec §7.8). */
  inputHistory: string;
  /** Sandbox state: manifests, base snapshots, run files, runner.lock, docker-config (spec §15.5). Never visible to any VM. */
  sandboxes: string;
  /** Re-downloadable data such as the public model market list. */
  cache: string;
  /** Cross-process presence markers, write epochs and session-writer locks (web spec §10.1). */
  locks: string;
}

/**
 * Root folder for everything freevibe stores. Override with FREEVIBE_HOME (used by tests). Always
 * absolute and without a trailing separator: a relative override is resolved against this process's
 * working directory. A detached runner derives the same paths only if it is spawned with the resolved
 * value (pass freevibeHome() as its FREEVIBE_HOME, never the raw variable).
 */
export function freevibeHome(): string {
  const override = process.env.FREEVIBE_HOME;
  return override && override.length > 0 ? path.resolve(override) : join(homedir(), ".freevibe");
}

export function freevibePaths(): FreevibePaths {
  const home = freevibeHome();
  return {
    home,
    keys: join(home, "keys.env"),
    config: join(home, "config.json"),
    usage: join(home, "usage.json"),
    usageDir: join(home, "usage"),
    backups: join(home, "backups"),
    pid: join(home, "gateway.pid"),
    log: join(home, "gateway.log"),
    catalogOverride: join(home, "catalog"),
    appState: join(home, "app.json"),
    sessions: join(home, "sessions"),
    undo: join(home, "undo"),
    inputHistory: join(home, "history"),
    sandboxes: join(home, "sandboxes"),
    cache: join(home, "cache"),
    locks: join(home, "locks"),
  };
}

/**
 * The work root for a given home: `<parent>/<name>-work`, a sibling of home, never inside it.
 * `pathApi` is node:path by default; tests pass path.win32 to check Windows spellings.
 * Throws when home is a filesystem root, which has no sibling.
 */
export function workRootFor(home: string, pathApi: PlatformPath = path): string {
  const resolved = pathApi.resolve(home);
  const parent = pathApi.dirname(resolved);
  if (parent === resolved) throw new Error(`FREEVIBE_HOME cannot be a filesystem root (${resolved}): sandbox copies need a sibling folder.`);
  return pathApi.join(parent, `${pathApi.basename(resolved)}-work`);
}

/**
 * Sandbox copies live here: a sibling of freevibeHome(), never inside it, so the dedicated VM can
 * mount this folder alone (spec §15.5). Follows FREEVIBE_HOME, so tests stay isolated.
 */
export function freevibeWorkRoot(): string {
  return workRootFor(freevibeHome());
}
