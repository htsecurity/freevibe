import { createHash } from "node:crypto";
import { lstat, mkdir, opendir, realpath, rename, rm } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { freevibeHome, freevibePaths, freevibeWorkRoot } from "../../lib/paths.js";
import { acquireProcessLock } from "../../lib/process-lock.js";
import { TREE_SKIP_DIRS } from "../../lib/tree-skip.js";
import { deniedByName, foldName } from "../fs/deny.js";
import { replaceFileNoFollow, type ProjectWriteRefusal } from "./apply-write.js";
import { readTreeFileNoFollow } from "./copy-read.js";
import { createColima } from "./engine/colima.js";
import { createHostSpawner } from "./host-spawn.js";
import { openSandboxSession, type OpenSandboxResult } from "./session.js";
import type { SandboxEvent, SandboxExecutor } from "./types.js";
import { workspacePaths } from "./workspace/layout.js";
import { lstatIfPresent } from "./workspace/safe-fs.js";


export function sandboxIdForProject(projectRoot: string): string {
  const hash = createHash("sha256").update(path.resolve(projectRoot)).digest("hex").slice(0, 12);
  return `sb-${hash}`;
}

export interface SandboxDiffEntry {
  readonly path: string;
  readonly kind: "added" | "modified" | "deleted";
  readonly bytes: number;
  /** sha256 (hex) of the copy's bytes that were read, for added and modified entries (what the user reviews). */
  readonly sha256?: string;
}

/** Files larger than this are left out of the diff and never applied. */
const MAX_TREE_FILE_BYTES = 2 * 1024 * 1024;

const sha256Of = (data: Uint8Array): string => createHash("sha256").update(data).digest("hex");

/** A skip folder (node_modules, .venv…) in any case: on a case-insensitive disk `NODE_MODULES` is node_modules. */
const isSkipFolder = (name: string): boolean => TREE_SKIP_DIRS.has(foldName(name));

/** Every small regular file under the real `root`, read without following a link anywhere (copy-read.ts). */
async function collectFiles(root: string, rel = "", out = new Map<string, Buffer>()): Promise<Map<string, Buffer>> {
  const dir = await opendir(path.join(root, rel)).catch(() => undefined);
  if (!dir) return out;
  for await (const entry of dir) {
    if (isSkipFolder(entry.name)) continue;
    const nextRel = rel ? `${rel}/${entry.name}` : entry.name;
    const full = path.join(root, nextRel);
    if (deniedByName(full) !== undefined) continue;
    const stat = await lstat(full).catch(() => undefined);
    if (!stat || stat.isSymbolicLink()) continue;
    if (stat.isDirectory()) {
      await collectFiles(root, nextRel, out);
    } else if (stat.isFile() && stat.size <= MAX_TREE_FILE_BYTES) {
      const content = await readTreeFileNoFollow(root, nextRel, { maxBytes: MAX_TREE_FILE_BYTES });
      if (content) out.set(nextRel, content);
    }
  }
  return out;
}

const realOrResolved = (dir: string): Promise<string> => realpath(dir).catch(() => path.resolve(dir));

/**
 * The copy's added, modified and deleted files against the project. It reads the copy by path: for an
 * open sandbox, call it inside the executor's whileQuiescent hold (S1 review R2-01), as /sandbox does.
 */
export async function diffSandboxWorkspace(projectRoot: string, sandboxRoot: string): Promise<SandboxDiffEntry[]> {
  const [realRoot, realCopy] = await Promise.all([realOrResolved(projectRoot), realOrResolved(sandboxRoot)]);
  const [hostFiles, sandboxFiles] = await Promise.all([collectFiles(realRoot), collectFiles(realCopy)]);
  const diffs: SandboxDiffEntry[] = [];
  for (const [rel, buf] of sandboxFiles) {
    const orig = hostFiles.get(rel);
    if (!orig) diffs.push({ path: rel, kind: "added", bytes: buf.byteLength, sha256: sha256Of(buf) });
    else if (!orig.equals(buf)) diffs.push({ path: rel, kind: "modified", bytes: buf.byteLength, sha256: sha256Of(buf) });
  }
  for (const [rel, buf] of hostFiles) {
    if (!sandboxFiles.has(rel)) diffs.push({ path: rel, kind: "deleted", bytes: buf.byteLength });
  }
  return diffs.sort((a, b) => a.path.localeCompare(b.path));
}

/**
 * Why an entry of the copy was not applied. `real-path-symlink` and `special-file` reuse the classifier's
 * block labels (review/flags.ts BLOCK_LABELS); `changed-after-review` is an entry whose bytes differ from
 * the hash the user was shown (or that was never shown); `deleted` entries are listed, never applied.
 */
export type ApplySkipReason = "deleted" | "denied" | "unreadable" | "changed-after-review" | ProjectWriteRefusal;

export interface ApplySkip {
  readonly path: string;
  readonly reason: ApplySkipReason;
}

export interface ApplyOptions {
  /** Only these copy-relative paths are applied. */
  readonly onlyPaths?: readonly string[];
  /**
   * path → sha256 (hex) the user reviewed (required, S1 review R2-01). An entry is written only if its
   * bytes still hash to it; an entry with no reviewed hash is skipped as `changed-after-review`.
   */
  readonly expected: ReadonlyMap<string, string>;
  /** Test seam: runs after the copy path's checks and before the copy file is opened (the race window). */
  readonly beforeCopyOpen?: (relativePath: string) => Promise<void>;
  /** Runs before each project write, once its bytes passed every check (F2: the tracker is noted first). */
  readonly beforeWrite?: () => Promise<void>;
}

/**
 * The open sandbox copy and its executor's quiescence hold (S1 review R2-01): the copy is read for an
 * apply only inside the hold, while nothing in the VM can write it. An open session's executor is one.
 */
export type QuietSandboxCopy = Pick<SandboxExecutor, "root" | "whileQuiescent">;

/** The hold could not confirm the sandbox is quiet (a command is running, or the engine did not answer). */
export interface SandboxBusy {
  readonly busy: true;
}

export interface ApplyResult {
  readonly applied: readonly string[];
  readonly skipped: readonly string[];
  /** Every skipped entry with its reason, in the same order as `skipped`. */
  readonly skips: readonly ApplySkip[];
}

async function applyEntry(realRoot: string, realCopy: string, entry: SandboxDiffEntry, options: ApplyOptions): Promise<ApplySkipReason | undefined> {
  const { expected } = options;
  if (entry.kind === "deleted") return "deleted";
  if (deniedByName(path.resolve(realRoot, entry.path)) !== undefined || entry.path.split("/").some(isSkipFolder)) return "denied";
  const data = await readTreeFileNoFollow(realCopy, entry.path, { maxBytes: MAX_TREE_FILE_BYTES, ...(options.beforeCopyOpen ? { beforeOpen: options.beforeCopyOpen } : {}) });
  if (!data) return "unreadable";
  if (expected.get(entry.path) !== sha256Of(data)) return "changed-after-review";
  await options.beforeWrite?.();
  const written = await replaceFileNoFollow(realRoot, entry.path, data);
  return written.ok ? undefined : written.reason;
}

/**
 * Applies the copy's added and modified files to the project (web spec §7.5 step 5). Everything runs
 * inside the copy's quiescence hold (S1 review R2-01): nothing is read when the sandbox cannot be
 * confirmed quiet (`{ busy: true }`). The diff is recomputed now; each copy file is read without following
 * a link anywhere (copy-read.ts) and written only when its bytes hash to the reviewed `expected` value;
 * each write is symlink-safe (apply-write.ts), so a link in the project (a file or a folder on the way) is
 * skipped as `real-path-symlink` instead of being written through.
 */
export async function applySandboxWorkspace(projectRoot: string, copy: QuietSandboxCopy, options: ApplyOptions): Promise<ApplyResult | SandboxBusy> {
  const held = await copy.whileQuiescent(() => applyQuietCopy(projectRoot, copy.root, options));
  return held.ok ? held.value : { busy: true };
}

async function applyQuietCopy(projectRoot: string, sandboxRoot: string, options: ApplyOptions): Promise<ApplyResult> {
  const [realRoot, realCopy] = await Promise.all([realpath(projectRoot), realpath(sandboxRoot)]);
  const diffs = await diffSandboxWorkspace(realRoot, realCopy);
  const wanted = options.onlyPaths ? new Set(options.onlyPaths) : undefined;
  const applied: string[] = [];
  const skips: ApplySkip[] = [];
  for (const entry of diffs) {
    if (wanted && !wanted.has(entry.path)) continue;
    const reason = await applyEntry(realRoot, realCopy, entry, options);
    if (reason === undefined) applied.push(entry.path);
    else skips.push({ path: entry.path, reason });
  }
  return { applied, skipped: skips.map((skip) => skip.path), skips };
}

export async function hasExistingSandbox(projectRoot: string): Promise<boolean> {
  const id = sandboxIdForProject(projectRoot);
  const paths = workspacePaths(id);
  const [manifest, parked, active] = await Promise.all([
    lstatIfPresent(paths.manifest),
    lstatIfPresent(paths.parkedWorkspace),
    lstatIfPresent(paths.workspace),
  ]);
  return Boolean(manifest && (parked?.isDirectory() || active?.isDirectory()));
}

/** Who has this project's sandbox open in another session (RF-5). */
export interface SandboxInUse {
  readonly pid: number;
}

/** `inUse`: another session (another process, or another one in this process) has this copy open. */
export type PersistentSandboxResult = OpenSandboxResult | { readonly ok: false; readonly inUse: SandboxInUse };

/** The lock a session holds on its project's sandbox copy while open; beside its state folder, which `fresh` deletes. */
export function sandboxOpenLockFile(projectRoot: string): string {
  return path.join(freevibePaths().sandboxes, `${sandboxIdForProject(projectRoot)}.open.lock`);
}

async function claimSandbox(projectRoot: string): Promise<{ readonly release: () => Promise<void> } | { readonly inUse: SandboxInUse }> {
  await mkdir(freevibePaths().sandboxes, { recursive: true, mode: 0o700 });
  const taken = await acquireProcessLock(sandboxOpenLockFile(projectRoot), { sandbox: sandboxIdForProject(projectRoot) });
  return taken.ok ? { release: () => taken.lock.release() } : { inUse: { pid: taken.holder?.pid ?? 0 } };
}

/**
 * Opens (or resumes) the project's persistent sandbox. RF-5: one session per copy, across processes. The
 * claim is taken before anything touches the copy (`fresh`'s delete, the active → parked move), held
 * while the session is open and released by its close() or by a failed open.
 */
export async function openPersistentSandbox(options: {
  readonly projectRoot: string;
  readonly gatewayPort: number;
  /** SC-15: host ports the sandbox must not reach besides the gateway's (the web app's port). */
  readonly extraClosedPorts?: readonly number[];
  readonly network?: "none" | "bridge";
  readonly fresh?: boolean;
  readonly signal?: AbortSignal;
  readonly emit?: (event: SandboxEvent) => void;
}): Promise<PersistentSandboxResult> {
  const claim = await claimSandbox(options.projectRoot);
  if ("inUse" in claim) return { ok: false, inUse: claim.inUse };
  let opened: OpenSandboxResult | undefined;
  try {
    opened = await openClaimedSandbox(options);
  } finally {
    if (!opened?.ok) await claim.release();
  }
  if (!opened.ok) return opened;
  const session = opened;
  return {
    ...session,
    networkMode: () => session.networkMode(),
    setNetwork: (mode) => session.setNetwork(mode),
    recheck: () => session.recheck(),
    close: async () => {
      try {
        await session.close();
      } finally {
        await claim.release();
      }
    },
  };
}

async function openClaimedSandbox(options: Parameters<typeof openPersistentSandbox>[0]): Promise<OpenSandboxResult> {
  const id = sandboxIdForProject(options.projectRoot);
  const paths = workspacePaths(id);
  if (options.fresh) {
    await rm(paths.activeDir, { recursive: true, force: true }).catch(() => undefined);
    await rm(paths.stateDir, { recursive: true, force: true }).catch(() => undefined);
  }
  const resume = !options.fresh && await hasExistingSandbox(options.projectRoot);
  if (resume && (await lstatIfPresent(paths.workspace))?.isDirectory() && !(await lstatIfPresent(paths.parkedWorkspace))) {
    await mkdir(paths.parkedDir, { recursive: true, mode: 0o700 });
    await rename(paths.workspace, paths.parkedWorkspace).catch(() => undefined);
    await rm(paths.activeDir, { recursive: true, force: true }).catch(() => undefined);
  }
  return openSandboxSession({
    projectRoot: options.projectRoot,
    id,
    gatewayPort: options.gatewayPort,
    ...(options.extraClosedPorts ? { extraClosedPorts: options.extraClosedPorts } : {}),
    signal: options.signal,
    resume,
    keepVmAlive: true,
    prepareImage: true,
    network: options.network ?? "bridge",
    emit: options.emit,
  });
}

/**
 * The project's sandbox copy on disk, open or not: the active copy, else the parked one. `undefined`
 * when there is no copy (nothing to lose on a reset).
 */
export async function existingSandboxCopy(projectRoot: string): Promise<string | undefined> {
  const paths = workspacePaths(sandboxIdForProject(projectRoot));
  for (const candidate of [paths.workspace, paths.parkedWorkspace]) {
    if ((await lstatIfPresent(candidate))?.isDirectory()) return candidate;
  }
  return undefined;
}

/**
 * Deletes the project's sandbox copy and state. RF-5: it takes the copy's open lock first, so a copy
 * another session (another process, or one still open in this process) has open is never deleted.
 */
export async function resetProjectSandbox(projectRoot: string): Promise<{ readonly ok: true } | { readonly ok: false; readonly inUse: SandboxInUse }> {
  const claim = await claimSandbox(projectRoot);
  if ("inUse" in claim) return { ok: false, inUse: claim.inUse };
  try {
    const paths = workspacePaths(sandboxIdForProject(projectRoot));
    await rm(paths.activeDir, { recursive: true, force: true }).catch(() => undefined);
    await rm(paths.stateDir, { recursive: true, force: true }).catch(() => undefined);
  } finally {
    await claim.release();
  }
  return { ok: true };
}

export async function sandboxVmStatus(): Promise<{ readonly colimaHome: string; readonly status: string; readonly workRoot: string }> {
  const colimaHome = path.join(freevibeHome(), "colima");
  const info = await lstatIfPresent(colimaHome);
  if (!info || !info.isDirectory()) {
    return { colimaHome, status: "not-initialized", workRoot: freevibeWorkRoot() };
  }
  const spawner = createHostSpawner({ projectRoots: [freevibeHome()] });
  const colima = createColima(spawner);
  const res = await colima.status().catch(() => undefined);
  return {
    colimaHome,
    status: res?.ok ? res.value : "unavailable",
    workRoot: freevibeWorkRoot(),
  };
}

export async function stopPersistentSandboxVm(): Promise<boolean> {
  const spawner = createHostSpawner({ projectRoots: [homedir()] });
  const colima = createColima(spawner);
  const res = await colima.stop();
  return res.ok;
}
