import { createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { foldComponent } from "../canonical.js";
import type { HostSpawner } from "../host-spawn.js";
import type { ManifestEntry, WorkspaceManifest } from "../types.js";
import { assertPrivateDirectory, assertWorkspacePaths, isWorkspaceId, type WorkspacePaths } from "./layout.js";
import { isWorkspaceRelativePath, safeReadFile, safeWriteFile } from "./safe-fs.js";

export const MAX_COPY_FILE_BYTES = 50_000_000;
export const MAX_COPY_FILES = 50_000;
export const MAX_COPY_BYTES = 1024 ** 3;
export const MAX_MANIFEST_BYTES = 32 * 1024 * 1024;
export const MAX_WORKSPACE_PATH_BYTES = 4_096;
const FILE_ARGV_BYTES = 64 * 1024;
const hostOnly = { quiescent: () => true };

const relativePath = z.string().refine((value) => isWorkspaceRelativePath(value) && Buffer.byteLength(value) <= MAX_WORKSPACE_PATH_BYTES);
const copiedFile = z.strictObject({
  path: relativePath,
  size: z.int().min(0).max(MAX_COPY_FILE_BYTES),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  mode: z.int().min(0).max(0o777),
});
const exclusionReason = z.enum(["deny-list", "git-dir", "node-modules", "gitignored", "skip-list", "symlink", "special-file", "hard-link", "too-large"]);
const manifestSchema: z.ZodType<WorkspaceManifest> = z.strictObject({
  v: z.literal(1),
  id: z.string().refine(isWorkspaceId),
  projectRoot: z.string().max(MAX_WORKSPACE_PATH_BYTES).refine((value) => path.isAbsolute(value) && !value.includes("\0")),
  createdAt: z.int().nonnegative(),
  entries: z.array(copiedFile).max(MAX_COPY_FILES),
  excluded: z.array(z.strictObject({ reason: exclusionReason, count: z.int().positive() })).max(exclusionReason.options.length),
  ignoreFiles: z.array(relativePath).max(MAX_COPY_FILES),
}).refine(({ entries, excluded, ignoreFiles }) => {
  const included = new Set(entries.map((entry) => entry.path));
  const bytes = entries.reduce((sum, entry) => sum + entry.size, 0);
  return bytes <= MAX_COPY_BYTES && included.size === entries.length &&
    new Set(excluded.map(({ reason }) => reason)).size === excluded.length &&
    new Set(ignoreFiles).size === ignoreFiles.length &&
    ignoreFiles.every((file) => included.has(file) && foldComponent(path.posix.basename(file)) === ".gitignore");
});

export function workspaceSha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** Read only a bounded, private manifest for the requested sandbox. */
export async function readWorkspaceManifest(paths: WorkspacePaths): Promise<WorkspaceManifest> {
  assertWorkspacePaths(paths);
  await assertPrivateDirectory(paths.stateDir);
  const bytes = await safeReadFile(paths.stateDir, "manifest.json", { ...hostOnly, maxBytes: MAX_MANIFEST_BYTES });
  const manifest = manifestSchema.parse(JSON.parse(bytes.toString("utf8")));
  if (manifest.id !== paths.id) throw new Error("Workspace manifest belongs to a different sandbox.");
  return manifest;
}

export async function writeWorkspaceManifest(paths: WorkspacePaths, manifest: WorkspaceManifest): Promise<void> {
  assertWorkspacePaths(paths);
  if (paths.id !== manifest.id) throw new Error("Workspace manifest belongs to a different sandbox.");
  const text = JSON.stringify(manifestSchema.parse(manifest));
  if (Buffer.byteLength(text) > MAX_MANIFEST_BYTES) throw new Error("Workspace manifest exceeds its limit.");
  await safeWriteFile(paths.stateDir, "manifest.json", text, hostOnly);
}

function entriesByFolder(entries: readonly ManifestEntry[]): Map<string, ManifestEntry[]> {
  const groups = new Map<string, ManifestEntry[]>();
  for (const entry of entries) {
    const folder = path.posix.dirname(entry.path);
    const group = groups.get(folder);
    if (group === undefined) groups.set(folder, [entry]);
    else group.push(entry);
  }
  return groups;
}

async function cloneBatch(spawner: HostSpawner, cp: string, inputs: readonly string[], target: string): Promise<void> {
  const flags = process.platform === "darwin" ? ["-c", "-p", "-P"] : ["--reflink=auto", "-p", "-P"];
  const result = await spawner.run({ kind: "cp", file: cp, cwd: "/", args: [...flags, ...inputs, target], maxOutputBytes: 2_048 });
  if (result.kind !== "exit" || result.code !== 0) throw new Error("Could not clone the verified workspace baseline.");
}

/** Only freshly written, host-only files can be passed to cp. No inherited metadata is read from the project. */
export async function cloneWorkspaceBaseline(paths: WorkspacePaths, entries: readonly ManifestEntry[], spawner: HostSpawner): Promise<void> {
  await mkdir(paths.base, { mode: 0o700 });
  const cp = spawner.resolve("cp");
  for (const [folder, group] of entriesByFolder(entries)) {
    const target = path.join(paths.base, folder);
    await mkdir(target, { recursive: true, mode: 0o700 });
    if (cp === undefined) {
      for (const entry of group) {
        const bytes = await safeReadFile(paths.privateStaging, entry.path, { ...hostOnly, maxBytes: entry.size });
        await safeWriteFile(paths.base, entry.path, bytes, { ...hostOnly, mode: entry.mode });
      }
      continue;
    }
    let inputs: string[] = [];
    let bytes = 0;
    for (const entry of group) {
      const input = path.join(paths.privateStaging, entry.path);
      const length = Buffer.byteLength(input) + 1;
      if (inputs.length > 0 && bytes + length > FILE_ARGV_BYTES) {
        await cloneBatch(spawner, cp, inputs, target);
        inputs = [];
        bytes = 0;
      }
      inputs.push(input);
      bytes += length;
    }
    if (inputs.length > 0) await cloneBatch(spawner, cp, inputs, target);
  }
  for (const entry of entries) {
    const bytes = await safeReadFile(paths.base, entry.path, { ...hostOnly, maxBytes: entry.size });
    if (workspaceSha256(bytes) !== entry.sha256) throw new Error("Workspace baseline differs from the verified copy.");
  }
}
