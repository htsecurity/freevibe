import { lstat, mkdir, rename, rm, statfs } from "node:fs/promises";
import path from "node:path";
import { projectRoot as realDirectory } from "../../fs/confine.js";
import { freevibeWorkRoot } from "../../../lib/paths.js";
import { createHostSpawner, type HostSpawner } from "../host-spawn.js";
import type { ManifestEntry, SandboxFailure, WorkspaceManifest } from "../types.js";
import { CopyRefused, projectInventory, sameDirectory, type Inventory } from "./inventory.js";
import { assertPrivateDirectory, assertSandboxRoots, ensureWorkspaceRoots, sandboxFolderRefusal, workspacePaths, type WorkspacePaths } from "./layout.js";
import { cloneWorkspaceBaseline, MAX_COPY_FILE_BYTES, workspaceSha256, writeWorkspaceManifest } from "./manifest.js";
import { copyingMarker, recordPartialCopy, sweepWorkspaceRetention } from "./retention.js";
import { lstatIfPresent, readWorkspaceRegularFile, safeReadFile, safeWriteFile, sameRegularFile } from "./safe-fs.js";

const MIN_DISK_RESERVE = 5_000_000_000n;
const hostOnly = { quiescent: () => true };
const sourceRead = { ...hostOnly, maxBytes: MAX_COPY_FILE_BYTES };

export interface CopyProjectOptions {
  readonly projectRoot: string;
  readonly id: string;
  readonly spawner?: HostSpawner;
  /** The unattended runner already reserved this ID and wrote its private run record. */
  readonly existingRunState?: boolean;
}

export type CopyProjectResult =
  | { readonly ok: true; readonly paths: WorkspacePaths; readonly manifest: WorkspaceManifest }
  | { readonly ok: false; readonly failure: SandboxFailure };

async function checkDisk(bytes: number): Promise<void> {
  const disk = await statfs(freevibeWorkRoot(), { bigint: true });
  const free = disk.bavail * disk.bsize;
  if (free < MIN_DISK_RESERVE + 2n * BigInt(bytes)) {
    const freeBytes = Number(free > BigInt(Number.MAX_SAFE_INTEGER) ? BigInt(Number.MAX_SAFE_INTEGER) : free);
    throw new CopyRefused({ kind: "disk-space", freeBytes });
  }
}

async function stageFiles(project: string, paths: WorkspacePaths, inventory: Inventory): Promise<ManifestEntry[]> {
  await mkdir(paths.privateStaging, { mode: 0o700 });
  const entries: ManifestEntry[] = [];
  let previousFolder: string | undefined;
  for (const file of inventory.files) {
    const { bytes, info } = await readWorkspaceRegularFile(project, file.path, sourceRead, file.info);
    const sha256 = workspaceSha256(bytes);
    if (file.ignoreHash !== undefined && file.ignoreHash !== sha256) throw new Error("Project ignore rules changed.");
    const mode = 0o600 | (Number(info.mode) & 0o111);
    const folder = path.dirname(path.join(paths.privateStaging, file.path));
    if (previousFolder !== folder) await mkdir(folder, { recursive: true, mode: 0o700 });
    previousFolder = folder;
    await safeWriteFile(paths.privateStaging, file.path, bytes, { ...hostOnly, mode });
    const staged = await safeReadFile(paths.privateStaging, file.path, { ...hostOnly, maxBytes: bytes.length });
    if (workspaceSha256(staged) !== sha256) throw new Error("Staged workspace does not match the project.");
    entries.push({ path: file.path, size: bytes.length, sha256, mode });
  }
  return entries;
}

async function verifySource(project: string, inventory: Inventory): Promise<void> {
  // Also record changes to ignore files which excluded themselves and were never copied.
  for (const dir of inventory.directories) {
    const actual = await lstat(path.join(project, dir.relative), { bigint: true });
    if (!sameDirectory(dir.info, actual)) throw new Error("Project directory changed before publication.");
  }
  for (const file of [...inventory.ignoreFiles, ...inventory.files]) {
    const actual = await lstat(path.join(project, file.path), { bigint: true });
    if (!sameRegularFile(file.info, actual)) throw new Error("Project changed before the copy was published.");
  }
}

const refused = (failure: SandboxFailure): CopyProjectResult => ({ ok: false, failure });

const isAlreadyPresent = (error: unknown): boolean => error instanceof Error && "code" in error && error.code === "EEXIST";

async function assertPreparedRun(paths: WorkspacePaths): Promise<void> {
  await assertPrivateDirectory(paths.stateDir);
  const run = await lstatIfPresent(path.join(paths.stateDir, "run.json"));
  if (!run?.isFile() || run.nlink !== 1n || (process.platform !== "win32" && (run.mode & 0o7777n) !== 0o600n)) {
    throw new Error("Prepared sandbox state requires a private run record.");
  }
  const existing = await Promise.all([paths.manifest, paths.base, paths.privateStaging, paths.parkedDir, paths.resultDir].map(lstatIfPresent));
  if (existing.some((entry) => entry !== undefined)) throw new CopyRefused({ kind: "busy", runId: paths.id });
}

/** A name-only preflight, then hardened byte copies into a fresh host-only tree before VM visibility. */
export async function copyProject(options: CopyProjectOptions): Promise<CopyProjectResult> {
  const paths = workspacePaths(options.id);
  let ownsState = false;
  let ownsActive = false;
  let ownsReservation = false;
  let committed = false;
  try {
    const reason = await sandboxFolderRefusal(options.projectRoot);
    if (reason !== undefined) return refused({ kind: "folder", reason });
    const project = await realDirectory(options.projectRoot);
    const inventory = await projectInventory(project);
    const spawner = options.spawner ?? createHostSpawner({ projectRoots: [project] });
    await ensureWorkspaceRoots(spawner);
    await sweepWorkspaceRetention();
    if (await lstatIfPresent(paths.activeDir) !== undefined ||
        (!options.existingRunState && await lstatIfPresent(paths.stateDir) !== undefined)) {
      return refused({ kind: "busy", runId: paths.id });
    }
    await checkDisk(inventory.bytes);
    try {
      if (options.existingRunState) {
        await assertPreparedRun(paths);
      } else {
        await mkdir(paths.stateDir, { mode: 0o700 });
        ownsState = true;
      }
      await recordPartialCopy(paths);
      ownsReservation = true;
    } catch (error) {
      if (isAlreadyPresent(error)) return refused({ kind: "busy", runId: paths.id });
      throw error;
    }
    const entries = await stageFiles(project, paths, inventory);
    await cloneWorkspaceBaseline(paths, entries, spawner);
    await verifySource(project, inventory);
    const manifest: WorkspaceManifest = {
      v: 1,
      id: paths.id,
      projectRoot: project,
      createdAt: Date.now(),
      entries,
      excluded: [...inventory.excluded].map(([reason, count]) => ({ reason, count })),
      ignoreFiles: inventory.files.filter(({ ignoreHash }) => ignoreHash !== undefined).map(({ path }) => path),
    };
    await mkdir(paths.activeDir, { mode: 0o700 });
    ownsActive = true;
    await rename(paths.privateStaging, paths.staging);
    await rename(paths.staging, paths.workspace);
    await assertSandboxRoots(project, paths.workspace);
    await writeWorkspaceManifest(paths, manifest);
    committed = true;
    await rm(copyingMarker(paths), { force: true }).catch(() => undefined);
    return { ok: true, paths, manifest };
  } catch (error) {
    if (error instanceof CopyRefused) return refused(error.failure);
    return refused({ kind: "copy-changed" });
  } finally {
    if (!committed) {
      if (ownsActive) await rm(paths.activeDir, { recursive: true, force: true });
      if (ownsState) {
        await rm(paths.stateDir, { recursive: true, force: true });
      } else if (ownsReservation) {
        for (const artifact of [paths.privateStaging, paths.base, paths.manifest, copyingMarker(paths)]) {
          await rm(artifact, { recursive: true, force: true });
        }
      }
    }
  }
}
