import { randomBytes } from "node:crypto";
import { chmod, lstat, mkdir, mkdtemp, open, rename, rm } from "node:fs/promises";
import { homedir, userInfo } from "node:os";
import path from "node:path";
import { canonicalPath, isInsideRoot, projectRoot as realDirectory } from "../../fs/confine.js";
import { deniedByName } from "../../fs/deny.js";
import { freevibePaths, freevibeWorkRoot } from "../../../lib/paths.js";
import { canonical } from "../canonical.js";
import { createHostSpawner, type HostSpawner } from "../host-spawn.js";
import type { FolderRefusal } from "../types.js";
import { lstatIfPresent, requireQuiescent } from "./safe-fs.js";

export interface WorkspacePaths {
  readonly id: string;
  readonly activeDir: string;
  readonly staging: string;
  readonly workspace: string;
  readonly runDir: string;
  readonly nonce: string;
  readonly stateDir: string;
  readonly privateStaging: string;
  readonly manifest: string;
  readonly base: string;
  readonly parkedDir: string;
  readonly parkedWorkspace: string;
  readonly resultDir: string;
}

const SYSTEM_STATE_DIRS = new Set(["docker-config", "image", "vm-users"]);

export function isWorkspaceId(id: string): boolean {
  return /^[a-z0-9][a-z0-9_-]{0,63}$/.test(id) && !id.startsWith("probe-") && !SYSTEM_STATE_DIRS.has(id) && canonical(id).kind === "name";
}

export function workspacePaths(id: string): WorkspacePaths {
  if (!isWorkspaceId(id)) throw new Error("Invalid sandbox workspace ID.");
  const activeDir = path.join(freevibeWorkRoot(), id);
  const stateDir = path.join(freevibePaths().sandboxes, id);
  const runDir = path.join(activeDir, "run");
  const parkedDir = path.join(stateDir, "parked");
  return {
    id,
    activeDir,
    staging: path.join(activeDir, ".staging"),
    workspace: path.join(activeDir, "ws"),
    runDir,
    nonce: path.join(runDir, "nonce"),
    stateDir,
    privateStaging: path.join(stateDir, ".staging"),
    manifest: path.join(stateDir, "manifest.json"),
    base: path.join(stateDir, "base"),
    parkedDir,
    parkedWorkspace: path.join(parkedDir, "ws"),
    resultDir: path.join(stateDir, "result"),
  };
}

export function assertWorkspacePaths(paths: WorkspacePaths): void {
  const expected = workspacePaths(paths.id);
  if (Object.entries(expected).some(([key, value]) => paths[key as keyof WorkspacePaths] !== value)) {
    throw new Error("Sandbox workspace paths do not match its ID.");
  }
}

const overlaps = (a: string, b: string): boolean => isInsideRoot(a, b) || isInsideRoot(b, a);

/** Refuses shared modes, other owners, symlinks and special files at private storage boundaries. */
export async function assertPrivateDirectory(directory: string): Promise<void> {
  const info = await lstat(directory);
  if (!info.isDirectory() || (process.platform !== "win32" && (info.uid !== process.getuid?.() || (info.mode & 0o7777) !== 0o700))) {
    throw new Error("Sandbox storage requires a private directory owned by this user.");
  }
}

export async function requireWorkspaceRoots(): Promise<void> {
  const { home, sandboxes } = freevibePaths();
  const work = freevibeWorkRoot();
  await assertPrivateDirectory(home);
  await assertPrivateDirectory(work);
  await assertPrivateDirectory(sandboxes);
  const [workReal, stateReal, workInfo, stateInfo] = await Promise.all([
    realDirectory(work), realDirectory(sandboxes), lstat(work), lstat(sandboxes),
  ]);
  if (overlaps(workReal, stateReal) || workInfo.dev !== stateInfo.dev) {
    throw new Error("Active and parked workspace roots must be separate directories on the same volume.");
  }
}

function actualHome(): string {
  try { return userInfo().homedir; } catch { return homedir(); }
}

export async function sandboxFolderRefusal(root: string): Promise<FolderRefusal | undefined> {
  const { home, sandboxes } = freevibePaths();
  const work = freevibeWorkRoot();
  const real = await realDirectory(root);
  if (real === path.parse(real).root) return "filesystem-root";
  const userHome = await realDirectory(actualHome());
  if (isInsideRoot(real, userHome) && isInsideRoot(userHome, real)) return "home";
  const systemFolders = process.platform === "win32"
    ? ["Windows", "Program Files", "Program Files (x86)"].map((name) => path.join(path.parse(real).root, name))
    : ["/bin", "/dev", "/etc", "/private/etc", "/proc", "/sbin", "/System", "/sys", "/usr"];
  if (systemFolders.some((folder) => isInsideRoot(folder, real)) || deniedByName(root) !== undefined || deniedByName(real) !== undefined) return "system-folder";
  const [realHome, realSandboxes, realWork] = await Promise.all([canonicalPath(home), canonicalPath(sandboxes), canonicalPath(work)]);
  if ([home, sandboxes, realHome, realSandboxes].some((folder) => isInsideRoot(folder, real))) return "inside-freevibe-home";
  if ([work, realWork].some((folder) => isInsideRoot(folder, real))) return "inside-work-root";
  if ([home, work, realHome, realWork].some((folder) => isInsideRoot(real, folder))) return "ancestor-of-freevibe";
  return undefined;
}

/** Executor boundary: both roots must exist; the copy must be strictly inside the active root. */
export async function assertSandboxRoots(projectRoot: string, workspaceRoot: string): Promise<void> {
  const workRoot = freevibeWorkRoot();
  const [project, workspace, work] = await Promise.all([realDirectory(projectRoot), realDirectory(workspaceRoot), realDirectory(workRoot)]);
  const spelling = path.resolve(workspaceRoot);
  const requested = isInsideRoot(work, spelling) ? spelling : path.resolve(work, path.relative(workRoot, spelling));
  if (overlaps(project, workspace) || !isInsideRoot(work, workspace) || isInsideRoot(workspace, work) ||
      requested !== workspace || !(await lstat(workspaceRoot)).isDirectory()) {
    throw new Error("Sandbox copy must be separate from the real project and inside the active workspace root.");
  }
}

async function marker(file: string): Promise<void> {
  if (await lstatIfPresent(file) === undefined) {
    try {
      await (await open(file, "wx", 0o600)).close();
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
    }
  }
  const info = await lstat(file);
  if (!info.isFile() || info.nlink !== 1) throw new Error("Sandbox marker is not a regular file.");
}

async function excludeFromTimeMachine(work: string, state: string, spawner: HostSpawner): Promise<void> {
  const excluded = path.join(state, ".time-machine-excluded");
  if (await lstatIfPresent(excluded) !== undefined) return marker(excluded);
  const tmutil = spawner.resolve("tmutil");
  if (tmutil === undefined) throw new Error("Time Machine exclusion utility is unavailable.");
  const result = await spawner.run({ kind: "tmutil", file: tmutil, args: ["addexclusion", work], cwd: "/" });
  if (result.kind !== "exit" || result.code !== 0) throw new Error("Could not exclude sandbox copies from Time Machine.");
  await marker(excluded);
}

export async function ensureWorkspaceRoots(spawner?: HostSpawner): Promise<void> {
  const { home, sandboxes } = freevibePaths();
  const work = freevibeWorkRoot();
  await mkdir(home, { recursive: true, mode: 0o700 });
  await assertPrivateDirectory(home);
  await Promise.all([work, sandboxes].map(async (folder) => mkdir(folder, { recursive: true, mode: 0o700 })));
  await requireWorkspaceRoots();
  await marker(path.join(work, ".metadata_never_index"));
  if (process.platform === "darwin") await excludeFromTimeMachine(work, sandboxes, spawner ?? createHostSpawner({ projectRoots: [] }));
}

/** P12 allocates a fresh folder separate from any live workspace. */
export async function createProbeDirectory(): Promise<string> {
  await requireWorkspaceRoots();
  return mkdtemp(path.join(freevibeWorkRoot(), "probe-"));
}

export async function prepareSandboxNonce(paths: WorkspacePaths): Promise<string> {
  assertWorkspacePaths(paths);
  await requireWorkspaceRoots();
  await assertPrivateDirectory(paths.activeDir);
  await assertPrivateDirectory(paths.workspace);
  await mkdir(paths.runDir, { mode: 0o700 }).catch((error: unknown) => {
    if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
  });
  await assertPrivateDirectory(paths.runDir);
  const nonce = randomBytes(32).toString("hex");
  const handle = await open(paths.nonce, "wx", 0o400);
  try {
    await handle.writeFile(nonce);
    if (process.platform !== "win32") await handle.chmod(0o400);
  } finally {
    await handle.close();
  }
  return nonce;
}

/** Move the copy outside the VM mount only after the caller confirms quiescence. */
export async function parkWorkspace(paths: WorkspacePaths, quiescent: () => boolean): Promise<void> {
  assertWorkspacePaths(paths);
  requireQuiescent({ quiescent });
  await requireWorkspaceRoots();
  await assertPrivateDirectory(paths.stateDir);
  if (await lstatIfPresent(paths.activeDir) === undefined) {
    await assertPrivateDirectory(paths.parkedDir);
    await assertPrivateDirectory(paths.parkedWorkspace);
    return;
  }
  await assertPrivateDirectory(paths.activeDir);
  await mkdir(paths.parkedDir, { recursive: true, mode: 0o700 });
  await assertPrivateDirectory(paths.parkedDir);
  const active = await lstatIfPresent(paths.workspace);
  const parked = await lstatIfPresent(paths.parkedWorkspace);
  requireQuiescent({ quiescent });
  if (active !== undefined) {
    if (!active.isDirectory() || parked !== undefined) throw new Error("Could not park the workspace safely.");
    if (process.platform !== "win32") await chmod(paths.workspace, 0o700);
    requireQuiescent({ quiescent });
    await rename(paths.workspace, paths.parkedWorkspace);
  } else if (!parked?.isDirectory()) {
    throw new Error("No workspace to park.");
  }
  await rm(paths.activeDir, { recursive: true });
}

export async function unparkWorkspace(paths: WorkspacePaths): Promise<void> {
  assertWorkspacePaths(paths);
  await requireWorkspaceRoots();
  await assertPrivateDirectory(paths.stateDir);
  await assertPrivateDirectory(paths.parkedDir);
  await assertPrivateDirectory(paths.parkedWorkspace);
  await mkdir(paths.activeDir, { mode: 0o700 });
  try {
    await rename(paths.parkedWorkspace, paths.workspace);
  } catch (error) {
    await rm(paths.activeDir, { recursive: true });
    throw error;
  }
}
