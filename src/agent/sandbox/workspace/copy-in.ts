import { lstat, mkdir, opendir, rename, rm, statfs } from "node:fs/promises";
import type { BigIntStats } from "node:fs";
import path from "node:path";
import { projectRoot as realDirectory } from "../../fs/confine.js";
import { deniedByName } from "../../fs/deny.js";
import { ignoreBudgetAfter, ignoredEntry, parseIgnore, type IgnoreMatcher } from "../../tools/ignore.js";
import { IGNORE_MAX_BYTES } from "../../tools/list-files.js";
import { freevibeWorkRoot } from "../../../lib/paths.js";
import { canonical } from "../canonical.js";
import { createHostSpawner, type HostSpawner } from "../host-spawn.js";
import type { ExclusionReason, ManifestEntry, SandboxFailure, WorkspaceManifest } from "../types.js";
import { assertPrivateDirectory, assertSandboxRoots, ensureWorkspaceRoots, sandboxFolderRefusal, workspacePaths, type WorkspacePaths } from "./layout.js";
import {
  cloneWorkspaceBaseline, MAX_COPY_BYTES, MAX_COPY_FILE_BYTES, MAX_COPY_FILES, MAX_MANIFEST_BYTES,
  MAX_WORKSPACE_PATH_BYTES, workspaceSha256, writeWorkspaceManifest,
} from "./manifest.js";
import { copyingMarker, recordPartialCopy, sweepWorkspaceRetention } from "./retention.js";
import { isWorkspaceRelativePath, lstatIfPresent, readWorkspaceRegularFile, safeReadFile, safeWriteFile, sameRegularFile } from "./safe-fs.js";

const SKIP = new Set(["dist", "build", ".next", "coverage", ".venv", "__pycache__"]);
const MAX_SCANNED_ENTRIES = 200_000;
const MAX_IGNORE_CHECKS = 5_000_000;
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

interface ProjectFile {
  readonly path: string;
  readonly info: BigIntStats;
  readonly ignoreHash?: string;
}

interface Directory {
  readonly relative: string;
  readonly inherited: readonly IgnoreMatcher[];
  readonly info: BigIntStats;
}

interface Inventory {
  readonly files: ProjectFile[];
  readonly directories: Directory[];
  readonly ignoreFiles: ProjectFile[];
  readonly excluded: Map<ExclusionReason, number>;
  bytes: number;
  estimatedManifestBytes: number;
  visited: number;
  ignoreChecks: number;
}

class CopyRefused extends Error {
  constructor(readonly failure: SandboxFailure) {
    super(failure.kind);
  }
}

function tooLarge({ files, bytes }: Inventory): never {
  throw new CopyRefused({ kind: "copy-too-large", files: files.length, bytes });
}

function countExcluded(inventory: Inventory, reason: ExclusionReason): void {
  inventory.excluded.set(reason, (inventory.excluded.get(reason) ?? 0) + 1);
}

function exclusionByName(relative: string): ExclusionReason | undefined {
  if (!isWorkspaceRelativePath(relative) || relative.includes("\uFFFD")) return "special-file";
  const components = relative.split("/").map((part) => canonical(part));
  if (components.some(({ kind, name }) => kind !== "name" || /[\\/]/.test(name))) return "special-file";
  const folded = components.map(({ name }) => name).join("/");
  const leaf = components.at(-1)?.name ?? "";
  if (leaf === ".git") return "git-dir";
  if (deniedByName(folded) !== undefined) return "deny-list";
  if (leaf === "node_modules") return "node-modules";
  if (SKIP.has(leaf)) return "skip-list";
  return undefined;
}

function fileExclusion(info: BigIntStats): ExclusionReason | undefined {
  if (info.isSymbolicLink()) return "symlink";
  if (!info.isFile()) return "special-file";
  if (info.nlink !== 1n) return "hard-link";
  if (info.size > BigInt(MAX_COPY_FILE_BYTES)) return "too-large";
  return undefined;
}

function sameDirectory(before: BigIntStats, after: BigIntStats): boolean {
  return before.isDirectory() && after.isDirectory() && before.dev === after.dev && before.ino === after.ino &&
    before.mtimeNs === after.mtimeNs && before.ctimeNs === after.ctimeNs;
}

function relativeChild(parent: string, name: string): string {
  return parent === "" ? name : `${parent}/${name}`;
}

async function directoryNames(file: string, expected: BigIntStats, inventory: Inventory): Promise<string[]> {
  const dir = await opendir(file);
  try {
    if (!sameDirectory(expected, await lstat(file, { bigint: true }))) throw new Error("Project directory changed.");
    const names: string[] = [];
    for (let entry = await dir.read(); entry !== null; entry = await dir.read()) {
      inventory.visited += 1;
      if (inventory.visited > MAX_SCANNED_ENTRIES) tooLarge(inventory);
      names.push(entry.name);
    }
    return names.sort();
  } finally {
    await dir.close();
  }
}

async function readFolderIgnore(root: string, relative: string, inherited: readonly IgnoreMatcher[]): Promise<{
  readonly matchers: readonly IgnoreMatcher[];
  readonly ignoredBy?: ProjectFile;
}> {
  const requested = path.join(root, relative, ".gitignore");
  const info = await lstatIfPresent(requested);
  // Git ignores a symlink .gitignore. For a hard link, refuse rather than read it or bypass its rules.
  if (!info?.isFile()) return { matchers: inherited };
  if (info.nlink !== 1n) throw new Error("Cannot safely apply hard-linked project ignore rules.");
  const file = relativeChild(relative, path.basename(await realDirectory(requested)));
  const { bytes } = await readWorkspaceRegularFile(root, file, { ...hostOnly, maxBytes: IGNORE_MAX_BYTES }, info);
  const matcher = parseIgnore(bytes.toString("utf8"), relative, ignoreBudgetAfter(inherited));
  if (matcher.skipped > 0) throw new Error("Could not apply every project ignore rule.");
  return { matchers: [...inherited, matcher], ignoredBy: { path: file, info, ignoreHash: workspaceSha256(bytes) } };
}

function includeFile(inventory: Inventory, file: ProjectFile): void {
  inventory.files.push(file);
  inventory.bytes += Number(file.info.size);
  inventory.estimatedManifestBytes += 192 + 2 * Buffer.byteLength(JSON.stringify(file.path));
  if (inventory.files.length > MAX_COPY_FILES || inventory.bytes > MAX_COPY_BYTES || inventory.estimatedManifestBytes > MAX_MANIFEST_BYTES) {
    tooLarge(inventory);
  }
}

async function projectInventory(root: string): Promise<Inventory> {
  const first = await lstat(root, { bigint: true });
  const inventory: Inventory = {
    files: [], directories: [{ relative: "", inherited: [], info: first }], ignoreFiles: [],
    excluded: new Map(), bytes: 0, estimatedManifestBytes: 16_384, visited: 0, ignoreChecks: 0,
  };
  for (const dir of inventory.directories) {
    const directory = path.join(root, dir.relative);
    if (await realDirectory(directory) !== directory) throw new Error("Project directory is no longer real.");
    const names = await directoryNames(directory, dir.info, inventory);
    const { matchers, ignoredBy } = await readFolderIgnore(root, dir.relative, dir.inherited);
    if (ignoredBy !== undefined) inventory.ignoreFiles.push(ignoredBy);
    const rules = matchers.reduce((count, matcher) => count + matcher.rules.length, 0);
    for (const name of names) {
      const relative = relativeChild(dir.relative, name);
      const nameExclusion = exclusionByName(relative);
      if (nameExclusion !== undefined) {
        countExcluded(inventory, nameExclusion);
        continue;
      }
      if (Buffer.byteLength(relative) > MAX_WORKSPACE_PATH_BYTES) tooLarge(inventory);
      inventory.ignoreChecks += rules;
      if (inventory.ignoreChecks > MAX_IGNORE_CHECKS) tooLarge(inventory);
      const info = await lstat(path.join(root, relative), { bigint: true });
      if (ignoredEntry(matchers, relative, info.isDirectory())) {
        countExcluded(inventory, "gitignored");
      } else if (info.isDirectory()) {
        if (info.dev !== first.dev) countExcluded(inventory, "special-file");
        else inventory.directories.push({ relative, inherited: matchers, info });
      } else {
        const reason = fileExclusion(info);
        if (reason !== undefined) countExcluded(inventory, reason);
        else includeFile(inventory, { path: relative, info, ignoreHash: relative === ignoredBy?.path ? ignoredBy.ignoreHash : undefined });
      }
    }
  }
  inventory.files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  return inventory;
}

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
