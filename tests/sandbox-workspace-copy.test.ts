import { chmod, link, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, statfs, symlink, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHostSpawner, type HostSpawnRequest } from "../src/agent/sandbox/host-spawn.js";
import { copyProject } from "../src/agent/sandbox/workspace/copy-in.js";
import { assertSandboxRoots, ensureWorkspaceRoots, parkWorkspace, prepareSandboxNonce, unparkWorkspace, workspacePaths } from "../src/agent/sandbox/workspace/layout.js";
import { readWorkspaceManifest } from "../src/agent/sandbox/workspace/manifest.js";
import { markWorkspaceReviewed, sweepWorkspaceRetention } from "../src/agent/sandbox/workspace/retention.js";
import { freevibeWorkRoot } from "../src/lib/paths.js";

const success = { kind: "exit", code: 0, signal: null, stdout: "", stderr: "", ms: 0, truncated: false } as const;
const day = 86_400_000;
let home: string;
let project: string;

beforeEach(async () => {
  home = await realpath(await mkdtemp(join(tmpdir(), "fv-copy-")));
  project = join(home, "project");
  await mkdir(project);
  vi.stubEnv("FREEVIBE_HOME", join(home, "freevibe"));
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(home, { recursive: true, force: true });
});

async function source(file: string, text: string): Promise<void> {
  const target = join(project, file);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, text);
}

function recordCopies(args: (readonly string[])[] = [], beforeClone?: () => Promise<void>) {
  const real = createHostSpawner({ projectRoots: [project] });
  return {
    ...real,
    async run(request: HostSpawnRequest) {
      if (request.kind === "tmutil") return success;
      args.push(request.args);
      await beforeClone?.();
      return real.run(request);
    },
  };
}

const disk = await statfs(tmpdir(), { bigint: true });
const lowDisk = disk.bavail * disk.bsize < 5_001_000_000n;

async function copied(id: string) {
  const result = await copyProject({ projectRoot: project, id, spawner: recordCopies() });
  if (!result.ok) throw new Error(JSON.stringify(result.failure));
  return result;
}

describe.skipIf(lowDisk)("sandbox workspace copy", () => {
  it("clones only eligible files and preserves their baseline and metadata", async () => {
    await source(".gitignore", "ignored.txt\n*.tmp\n");
    await source("src/.gitignore", "!ok.tmp\n/local.txt\n");
    await source("src/ok.tmp", "keep");
    await source("run.sh", "#!/bin/sh\n");
    await source(".env", "fixture");
    await source(".git/config", "fixture");
    await source("src/.ssh/fixture", "fixture");
    await source("src/local.txt", "fixture");
    await source("ignored.txt", "fixture");
    await source("src/node_modules/fixture", "fixture");
    await source("src/dist/fixture", "fixture");
    const before = await lstat(join(project, "run.sh"));
    if (process.platform !== "win32") await chmod(join(project, "run.sh"), 0o755);
    if (process.platform !== "win32") await symlink("run.sh", join(project, "alias"));
    await link(join(project, ".env"), join(project, "linked.txt"));
    const calls: (readonly string[])[] = [];
    const result = await copyProject({ projectRoot: project, id: "included", spawner: recordCopies(calls) });
    if (!result.ok) throw new Error(JSON.stringify(result.failure));
    expect(result.manifest.entries.map((entry) => entry.path)).toEqual([".gitignore", "run.sh", "src/.gitignore", "src/ok.tmp"]);
    expect(result.manifest.ignoreFiles).toEqual([".gitignore", "src/.gitignore"]);
    expect(result.manifest.excluded).toEqual(expect.arrayContaining([{ reason: "deny-list", count: 2 }, { reason: "hard-link", count: 1 }]));
    expect(calls.flat().filter((arg) => arg.startsWith(project))).toEqual([]);
    if (process.platform !== "win32") {
      expect(calls.flat().filter((arg) => arg.startsWith(result.paths.privateStaging))).toEqual([
        join(result.paths.privateStaging, ".gitignore"), join(result.paths.privateStaging, "run.sh"),
        join(result.paths.privateStaging, "src/.gitignore"), join(result.paths.privateStaging, "src/ok.tmp"),
      ]);
    }
    expect(await readWorkspaceManifest(result.paths)).toEqual(result.manifest);
    expect(await readFile(join(result.paths.base, "src", "ok.tmp"), "utf8")).toBe("keep");
    expect(await lstat(join(project, "run.sh"))).toMatchObject({ mtimeMs: before.mtimeMs });
    if (process.platform !== "win32") expect((await lstat(join(result.paths.workspace, "run.sh"))).mode & 0o100).toBe(0o100);
    expect((await readdir(result.paths.workspace)).sort()).toEqual([".gitignore", "run.sh", "src"]);
  });

  it("skips a file over 50 MB before reading it", async () => {
    await source("big.bin", "");
    await truncate(join(project, "big.bin"), 51_000_000);
    const { manifest } = await copied("large-file");
    expect(manifest.entries).toEqual([]);
    expect(manifest.excluded).toContainEqual({ reason: "too-large", count: 1 });
  });

  it("checks the aggregate size before creating a workspace", async () => {
    const files = 22;
    const bytes = 49_000_000;
    for (let index = 0; index < files; index += 1) {
      const file = `sparse-${index}.bin`;
      await source(file, "");
      await truncate(join(project, file), bytes);
    }
    await expect(copyProject({ projectRoot: project, id: "aggregate", spawner: recordCopies() })).resolves.toEqual({
      ok: false, failure: { kind: "copy-too-large", files, bytes: files * bytes },
    });
    await expect(lstat(freevibeWorkRoot())).rejects.toMatchObject({ code: "ENOENT" });
  });

  it.skipIf(process.platform === "win32")("keeps a changed project out of the active workspace", async () => {
    await source("file", "before");
    const paths = workspacePaths("changed");
    const observed: boolean[] = [];
    const spawner = recordCopies([], async () => {
      observed.push(await lstat(paths.activeDir).then(() => true, () => false));
      await writeFile(join(project, "file"), "after");
    });
    await expect(copyProject({ projectRoot: project, id: paths.id, spawner })).resolves.toEqual({
      ok: false, failure: { kind: "copy-changed" },
    });
    expect(observed).toEqual([false]);
    await expect(lstat(paths.stateDir)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(lstat(paths.activeDir)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it.skipIf(process.platform !== "darwin")("preserves file bytes without importing source extended attributes", async () => {
    await source("file", "visible data");
    const attribute = "org.freevibe.fixture";
    execFileSync("/usr/bin/xattr", ["-w", attribute, "fixture metadata", join(project, "file")]);
    const { paths } = await copied("metadata");
    for (const root of [paths.workspace, paths.base]) {
      expect(await readFile(join(root, "file"), "utf8")).toBe("visible data");
      expect(execFileSync("/usr/bin/xattr", [join(root, "file")], { encoding: "utf8" })).not.toContain(attribute);
    }
  });

  it("protects the real project, parks only when quiet and keeps a private nonce", async () => {
    await source("file", "original");
    const { paths } = await copied("parking");
    await expect(assertSandboxRoots(project, paths.workspace)).resolves.toBeUndefined();
    await expect(assertSandboxRoots(project, project)).rejects.toThrow();
    await expect(assertSandboxRoots(project, join(project, "subfolder"))).rejects.toThrow();
    await expect(assertSandboxRoots(project, home)).rejects.toThrow();
    const nonce = await prepareSandboxNonce(paths);
    expect(await readFile(paths.nonce, "utf8")).toBe(nonce);
    if (process.platform !== "win32") expect((await lstat(paths.nonce)).mode & 0o777).toBe(0o400);
    await expect(prepareSandboxNonce(paths)).rejects.toThrow();
    await writeFile(join(paths.workspace, "file"), "sandbox");
    await expect(parkWorkspace(paths, () => false)).rejects.toThrow();
    await parkWorkspace(paths, () => true);
    await expect(lstat(paths.activeDir)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(join(paths.parkedWorkspace, "file"), "utf8")).toBe("sandbox");
    await unparkWorkspace(paths);
    expect(await readFile(join(paths.workspace, "file"), "utf8")).toBe("sandbox");
    expect(await readFile(join(project, "file"), "utf8")).toBe("original");
  });

  it("purges expired parked work using the appropriate retention period", async () => {
    await source("file", "original");
    const reviewed = await copied("reviewed");
    const unreviewed = await copied("unreviewed");
    await parkWorkspace(reviewed.paths, () => true);
    await parkWorkspace(unreviewed.paths, () => true);
    const now = Math.max(reviewed.manifest.createdAt, unreviewed.manifest.createdAt);
    await markWorkspaceReviewed(reviewed.paths, "applied", now);
    await sweepWorkspaceRetention({ now: now + 8 * day });
    await expect(lstat(reviewed.paths.stateDir)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(join(unreviewed.paths.parkedWorkspace, "file"), "utf8")).toBe("original");
    await sweepWorkspaceRetention({ now: now + 31 * day });
    await expect(lstat(unreviewed.paths.stateDir)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("cleans a previous incomplete staging directory without touching a manifest-backed copy", async () => {
    await source("file", "original");
    const live = await copied("live");
    const partial = workspacePaths("partial");
    await mkdir(partial.staging, { recursive: true, mode: 0o700 });
    await mkdir(partial.stateDir, { mode: 0o700 });
    await sweepWorkspaceRetention({ now: Date.now() + day });
    await expect(lstat(partial.activeDir)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(lstat(partial.stateDir)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(join(live.paths.workspace, "file"), "utf8")).toBe("original");
    expect(await readdir(freevibeWorkRoot())).toContain(".metadata_never_index");
  });

  it("refuses a manifest larger than its read limit", async () => {
    await source("file", "original");
    const { paths } = await copied("bad-manifest");
    await truncate(paths.manifest, 40 * 1024 * 1024);
    await expect(readWorkspaceManifest(paths)).rejects.toThrow(/limit/);
  });

  it("uses a prepared job directory only when explicitly requested", async () => {
    await source("file", "original");
    const paths = workspacePaths("prepared");
    const spawner = recordCopies();
    await ensureWorkspaceRoots(spawner);
    await mkdir(paths.stateDir, { mode: 0o700 });
    await writeFile(join(paths.stateDir, "run.json"), '{"v":1}', { mode: 0o600 });
    await expect(copyProject({ projectRoot: project, id: paths.id, spawner })).resolves.toMatchObject({
      ok: false, failure: { kind: "busy" },
    });
    await expect(copyProject({ projectRoot: project, id: paths.id, spawner, existingRunState: true })).resolves.toMatchObject({ ok: true });
    expect(await readFile(join(paths.workspace, "file"), "utf8")).toBe("original");
    expect(await readFile(join(paths.stateDir, "run.json"), "utf8")).toBe('{"v":1}');
  });

  it.skipIf(process.platform === "win32")("preserves prepared job state and releases its reservation after a failed copy", async () => {
    await source("file", "original");
    const paths = workspacePaths("prepared-failure");
    await ensureWorkspaceRoots(recordCopies());
    await mkdir(paths.stateDir, { mode: 0o700 });
    const records = ["run.json", "status.json", "progress.jsonl", "stop.request"];
    for (const record of records) await writeFile(join(paths.stateDir, record), record, { mode: 0o600 });
    const spawner = recordCopies([], async () => { await writeFile(join(project, "file"), "changed"); });
    await expect(copyProject({ projectRoot: project, id: paths.id, spawner, existingRunState: true })).resolves.toEqual({
      ok: false, failure: { kind: "copy-changed" },
    });
    expect((await readdir(paths.stateDir)).sort()).toEqual([...records].sort());
    for (const record of records) expect(await readFile(join(paths.stateDir, record), "utf8")).toBe(record);
    await expect(copyProject({ projectRoot: project, id: paths.id, spawner: recordCopies(), existingRunState: true })).resolves.toMatchObject({ ok: true });
  });

  it.runIf(Boolean(process.env.CI) && process.platform !== "win32")("matches git on the supported nested ignore rules", async () => {
    await source(".gitignore", "*.tmp\nignored/\n");
    await source("src/.gitignore", "!ok.tmp\n/local.txt\n");
    const files = ["src/ok.tmp", "src/other.tmp", "src/local.txt", "ignored/hidden.txt", "visible.txt"];
    for (const file of files) await source(file, "fixture");
    const env = { PATH: "/usr/bin:/bin", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
    execFileSync("/usr/bin/git", ["-C", project, "init", "-q"], { cwd: "/", env });
    const ignored = execFileSync("/usr/bin/git", ["-C", project, "check-ignore", "--", ...files], { cwd: "/", env, encoding: "utf8" });
    const { manifest } = await copied("ignore-parity");
    const present = new Set(manifest.entries.map((entry) => entry.path));
    expect(files.filter((file) => !present.has(file))).toEqual(ignored.trim().split("\n"));
  });
});
import { execFileSync } from "node:child_process";
