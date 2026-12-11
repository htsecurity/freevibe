/**
 * The project walk behind the sandbox copy (copy-in.ts), moved here unchanged so the Arena (src/arena/)
 * copies a project with exactly the same rules: .gitignore, .git, node_modules, the deny list, build
 * output, symlinks, hard links and the size limits. Nothing here writes; copy-in.ts decides what a
 * refusal (CopyRefused) means for a sandbox.
 */
import { lstat, opendir } from "node:fs/promises";
import type { BigIntStats } from "node:fs";
import path from "node:path";
import { projectRoot as realDirectory } from "../../fs/confine.js";
import { deniedByName } from "../../fs/deny.js";
import { ignoreBudgetAfter, ignoredEntry, parseIgnore, type IgnoreMatcher } from "../../tools/ignore.js";
import { IGNORE_MAX_BYTES } from "../../tools/list-files.js";
import { canonical } from "../canonical.js";
import type { ExclusionReason, SandboxFailure } from "../types.js";
import { MAX_COPY_BYTES, MAX_COPY_FILE_BYTES, MAX_COPY_FILES, MAX_MANIFEST_BYTES, MAX_WORKSPACE_PATH_BYTES, workspaceSha256 } from "./manifest.js";
import { isWorkspaceRelativePath, lstatIfPresent, readWorkspaceRegularFile } from "./safe-fs.js";

const SKIP = new Set(["dist", "build", ".next", "coverage", ".venv", "__pycache__"]);
const MAX_SCANNED_ENTRIES = 200_000;
const MAX_IGNORE_CHECKS = 5_000_000;
const hostOnly = { quiescent: () => true };

export interface ProjectFile {
  readonly path: string;
  readonly info: BigIntStats;
  readonly ignoreHash?: string;
}

interface Directory {
  readonly relative: string;
  readonly inherited: readonly IgnoreMatcher[];
  readonly info: BigIntStats;
}

export interface Inventory {
  readonly files: ProjectFile[];
  readonly directories: Directory[];
  readonly ignoreFiles: ProjectFile[];
  readonly excluded: Map<ExclusionReason, number>;
  bytes: number;
  estimatedManifestBytes: number;
  visited: number;
  ignoreChecks: number;
}

export class CopyRefused extends Error {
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

export function sameDirectory(before: BigIntStats, after: BigIntStats): boolean {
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

export async function projectInventory(root: string): Promise<Inventory> {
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

