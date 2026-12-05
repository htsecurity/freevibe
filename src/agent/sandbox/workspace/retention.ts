import { open, opendir, rename, rm } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { isNotFound } from "../../../lib/fsx.js";
import { freevibePaths, freevibeWorkRoot } from "../../../lib/paths.js";
import { assertPrivateDirectory, assertWorkspacePaths, isWorkspaceId, requireWorkspaceRoots, workspacePaths, type WorkspacePaths } from "./layout.js";
import { lstatIfPresent, safeReadFile, safeWriteFile } from "./safe-fs.js";

const DAY = 86_400_000;
const PARTIAL_GRACE_MS = 5 * 60_000;
const MAX_SCANNED_PER_ROOT = 50_000;
const hostOnly = { quiescent: () => true };
const COPY_MARKER = ".copying.json";
const REVIEW_STAMP = ".reviewed.json";
const reviewedSchema = z.strictObject({ v: z.literal(1), outcome: z.enum(["applied", "discarded"]), at: z.int().nonnegative() });
const copyingSchema = z.strictObject({ v: z.literal(1), pid: z.int().positive() });

type ReviewOutcome = z.infer<typeof reviewedSchema>["outcome"];

export function copyingMarker(paths: WorkspacePaths): string {
  return path.join(paths.stateDir, COPY_MARKER);
}

export async function recordPartialCopy(paths: WorkspacePaths): Promise<void> {
  const marker = copyingMarker(paths);
  const handle = await open(marker, "wx", 0o600);
  try {
    try {
      await handle.writeFile(JSON.stringify({ v: 1, pid: process.pid }));
    } finally {
      await handle.close();
    }
  } catch (error) {
    await rm(marker, { force: true });
    throw error;
  }
}

export async function markWorkspaceReviewed(paths: WorkspacePaths, outcome: ReviewOutcome, now = Date.now()): Promise<void> {
  assertWorkspacePaths(paths);
  await requireWorkspaceRoots();
  await assertPrivateDirectory(paths.stateDir);
  await assertPrivateDirectory(paths.parkedDir);
  await assertPrivateDirectory(paths.parkedWorkspace);
  const stamp = reviewedSchema.parse({ v: 1, outcome, at: now });
  await safeWriteFile(paths.stateDir, REVIEW_STAMP, JSON.stringify(stamp), hostOnly);
}

async function readRecord<T>(root: string, file: string, schema: z.ZodType<T>): Promise<T | undefined> {
  if (await lstatIfPresent(path.join(root, file)) === undefined) return undefined;
  const bytes = await safeReadFile(root, file, { ...hostOnly, maxBytes: 512 });
  return schema.parse(JSON.parse(bytes.toString("utf8")));
}

function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return !(error instanceof Error && "code" in error && error.code === "ESRCH");
  }
}

function purgePath(paths: WorkspacePaths): string {
  return path.join(paths.stateDir, ".purging");
}

async function finishPurge(paths: WorkspacePaths): Promise<void> {
  if (await lstatIfPresent(path.join(paths.stateDir, "run.json")) === undefined) {
    await rm(paths.stateDir, { recursive: true, force: true });
    return;
  }
  // Retain job metadata used by /trabajos. Remove the claimed directory last so a crash is retryable.
  for (const artifact of [paths.base, paths.resultDir, paths.parkedDir, paths.manifest, path.join(paths.stateDir, REVIEW_STAMP)]) {
    await rm(artifact, { recursive: true, force: true });
  }
  await rm(purgePath(paths), { recursive: true, force: true });
}

async function purgeExpired(paths: WorkspacePaths, now: number): Promise<"reviewed" | "unreviewed" | undefined> {
  if (await lstatIfPresent(paths.activeDir) !== undefined) return undefined;
  const purging = purgePath(paths);
  if ((await lstatIfPresent(purging))?.isDirectory()) {
    await finishPurge(paths);
    return undefined;
  }
  const parked = await lstatIfPresent(paths.parkedDir);
  if (!parked?.isDirectory()) return undefined;
  const manifest = await lstatIfPresent(paths.manifest);
  if (!manifest?.isFile() || manifest.nlink !== 1n) return undefined;
  const stamp = await readRecord(paths.stateDir, REVIEW_STAMP, reviewedSchema);
  const expiry = stamp === undefined ? Math.max(Number(manifest.mtimeMs), Number(parked.mtimeMs)) + 30 * DAY : stamp.at + 7 * DAY;
  if (now < expiry) return undefined;
  // Compete with unpark for the source directory without deleting files a resume might be opening.
  await rename(paths.parkedWorkspace, purging);
  await finishPurge(paths);
  return stamp === undefined ? "unreviewed" : "reviewed";
}

async function cleanPartial(paths: WorkspacePaths, now: number): Promise<boolean> {
  const state = await lstatIfPresent(paths.stateDir);
  const active = await lstatIfPresent(paths.activeDir);
  if ((state !== undefined && !state.isDirectory()) || (active !== undefined && !active.isDirectory())) return false;
  if (await lstatIfPresent(paths.manifest) !== undefined) return false;
  const copy = await readRecord(paths.stateDir, COPY_MARKER, copyingSchema);
  const staging = await lstatIfPresent(paths.staging);
  const privateStaging = await lstatIfPresent(paths.privateStaging);
  if (copy === undefined && !staging?.isDirectory() && !privateStaging?.isDirectory()) return false;
  if (copy !== undefined && processExists(copy.pid)) return false;
  if (now - Math.max(Number(state?.mtimeMs ?? 0n), Number(active?.mtimeMs ?? 0n)) < PARTIAL_GRACE_MS) return false;
  if (active !== undefined && (staging?.isDirectory() || copy !== undefined)) await rm(paths.activeDir, { recursive: true });
  if (state !== undefined) {
    if (await lstatIfPresent(path.join(paths.stateDir, "run.json")) !== undefined) {
      for (const artifact of [paths.privateStaging, paths.base, copyingMarker(paths)]) await rm(artifact, { recursive: true, force: true });
    } else {
      await rm(paths.stateDir, { recursive: true });
    }
  }
  return true;
}

async function* workspaceIds(root: string): AsyncGenerator<string> {
  const directory = await opendir(root);
  let visited = 0;
  for await (const entry of directory) {
    if ((visited += 1) > MAX_SCANNED_PER_ROOT) return;
    if (entry.isDirectory() && isWorkspaceId(entry.name)) yield entry.name;
  }
}

export interface WorkspaceRetentionReport {
  readonly removed: readonly string[];
  readonly expiredUnreviewed: readonly string[];
}

export async function sweepWorkspaceRetention({ now = Date.now() }: { readonly now?: number } = {}): Promise<WorkspaceRetentionReport> {
  const removed: string[] = [];
  const expiredUnreviewed: string[] = [];
  const { sandboxes } = freevibePaths();
  try {
    await requireWorkspaceRoots();
  } catch (error) {
    if (isNotFound(error)) return { removed, expiredUnreviewed };
    throw error;
  }
  const seen = new Set<string>();
  for (const root of [sandboxes, freevibeWorkRoot()]) {
    for await (const id of workspaceIds(root)) {
      if (seen.has(id)) continue;
      seen.add(id);
      const paths = workspacePaths(id);
      try {
        if (await cleanPartial(paths, now)) {
          removed.push(id);
          continue;
        }
        if ((await lstatIfPresent(paths.stateDir))?.isDirectory() !== true) continue;
        await assertPrivateDirectory(paths.stateDir);
        const expired = await purgeExpired(paths, now);
        if (expired !== undefined) removed.push(id);
        if (expired === "unreviewed") expiredUnreviewed.push(id);
      } catch {
        // A bad or concurrently moved record never authorizes removal of other workspaces.
      }
    }
  }
  return { removed, expiredUnreviewed };
}
