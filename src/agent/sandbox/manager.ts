import { createHash } from "node:crypto";
import { lstat, mkdir, opendir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { freevibeHome, freevibeWorkRoot } from "../../lib/paths.js";
import { isInsideRoot } from "../fs/confine.js";
import { deniedByName } from "../fs/deny.js";
import { createColima } from "./engine/colima.js";
import { createHostSpawner } from "./host-spawn.js";
import { openSandboxSession, type OpenSandboxResult } from "./session.js";
import type { SandboxEvent } from "./types.js";
import { workspacePaths } from "./workspace/layout.js";
import { lstatIfPresent } from "./workspace/safe-fs.js";

const SKIP_DIRS = new Set([".git", "node_modules", ".venv", "__pycache__", ".next"]);

export function sandboxIdForProject(projectRoot: string): string {
  const hash = createHash("sha256").update(path.resolve(projectRoot)).digest("hex").slice(0, 12);
  return `sb-${hash}`;
}

export interface SandboxDiffEntry {
  readonly path: string;
  readonly kind: "added" | "modified" | "deleted";
  readonly bytes: number;
}

async function collectFiles(root: string, rel = "", out = new Map<string, Buffer>()): Promise<Map<string, Buffer>> {
  const dir = await opendir(path.join(root, rel)).catch(() => undefined);
  if (!dir) return out;
  for await (const entry of dir) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const nextRel = rel ? `${rel}/${entry.name}` : entry.name;
    const full = path.join(root, nextRel);
    if (deniedByName(full) !== undefined) continue;
    const stat = await lstat(full).catch(() => undefined);
    if (!stat || stat.isSymbolicLink()) continue;
    if (stat.isDirectory()) {
      await collectFiles(root, nextRel, out);
    } else if (stat.isFile() && stat.size <= 2 * 1024 * 1024) {
      const content = await readFile(full).catch(() => undefined);
      if (content) out.set(nextRel, content);
    }
  }
  return out;
}

export async function diffSandboxWorkspace(projectRoot: string, sandboxRoot: string): Promise<SandboxDiffEntry[]> {
  const [hostFiles, sandboxFiles] = await Promise.all([collectFiles(projectRoot), collectFiles(sandboxRoot)]);
  const diffs: SandboxDiffEntry[] = [];
  for (const [rel, buf] of sandboxFiles) {
    const orig = hostFiles.get(rel);
    if (!orig) diffs.push({ path: rel, kind: "added", bytes: buf.byteLength });
    else if (!orig.equals(buf)) diffs.push({ path: rel, kind: "modified", bytes: buf.byteLength });
  }
  for (const [rel, buf] of hostFiles) {
    if (!sandboxFiles.has(rel)) diffs.push({ path: rel, kind: "deleted", bytes: buf.byteLength });
  }
  return diffs.sort((a, b) => a.path.localeCompare(b.path));
}

export async function applySandboxWorkspace(
  projectRoot: string,
  sandboxRoot: string,
  onlyPaths?: readonly string[],
): Promise<{ readonly applied: readonly string[]; readonly skipped: readonly string[] }> {
  const diffs = await diffSandboxWorkspace(projectRoot, sandboxRoot);
  const wanted = onlyPaths ? new Set(onlyPaths) : undefined;
  const applied: string[] = [];
  const skipped: string[] = [];

  for (const entry of diffs) {
    if (wanted && !wanted.has(entry.path)) continue;
    if (entry.kind === "deleted") {
      skipped.push(entry.path);
      continue;
    }
    const dest = path.resolve(projectRoot, entry.path);
    const src = path.resolve(sandboxRoot, entry.path);
    if (!isInsideRoot(projectRoot, dest) || !isInsideRoot(sandboxRoot, src) || deniedByName(dest) !== undefined) {
      skipped.push(entry.path);
      continue;
    }
    const data = await readFile(src).catch(() => undefined);
    if (!data) {
      skipped.push(entry.path);
      continue;
    }
    await mkdir(path.dirname(dest), { recursive: true });
    await writeFile(dest, data);
    applied.push(entry.path);
  }
  return { applied, skipped };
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

export async function openPersistentSandbox(options: {
  readonly projectRoot: string;
  readonly gatewayPort: number;
  readonly network?: "none" | "bridge";
  readonly fresh?: boolean;
  readonly signal?: AbortSignal;
  readonly emit?: (event: SandboxEvent) => void;
}): Promise<OpenSandboxResult> {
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

export async function resetProjectSandbox(projectRoot: string): Promise<void> {
  const id = sandboxIdForProject(projectRoot);
  const paths = workspacePaths(id);
  await rm(paths.activeDir, { recursive: true, force: true }).catch(() => undefined);
  await rm(paths.stateDir, { recursive: true, force: true }).catch(() => undefined);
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
