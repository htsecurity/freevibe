/**
 * host-spawn.ts runtime checks (spec §15.3, §15.6, §15.15 Invariant 1, A15.1): the allowlist, absolute
 * binaries from fixed folders (never PATH), cwd "/", the COLIMA_HOME guard, and the hard deadlines that
 * SIGKILL the whole process group. Every spawn goes to a fake binary in a scratch folder: the real
 * docker and colima are never started.
 */
import { chmod, copyFile, mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createHostSpawner,
  createHostSpawnerForTests,
  effectiveDeadlineMs,
  POSIX_BINARY_FOLDERS,
  SPAWN_KINDS,
  type HostSpawner,
  type HostSpawnerOptions,
  type SpawnBinary,
} from "../src/agent/sandbox/host-spawn.js";
import { allBinariesIn, createFakeBin, pidAlive, waitForCalls, type FakeBinFolder } from "./helpers/fake-docker.js";

const isWin = process.platform === "win32";
let fake: FakeBinFolder;
let home: string;
let savedHome: string | undefined;

beforeEach(async () => {
  fake = await createFakeBin();
  home = join(await realpath(await mkdtemp(join(tmpdir(), "fv-hs-home-"))), "fvhome");
  await mkdir(home);
  savedHome = process.env.FREEVIBE_HOME;
  process.env.FREEVIBE_HOME = home;
});

afterEach(async () => {
  if (savedHome === undefined) delete process.env.FREEVIBE_HOME;
  else process.env.FREEVIBE_HOME = savedHome;
  await fake.cleanup();
  await rm(join(home, ".."), { recursive: true, force: true });
});

/** A spawner whose every binary lives in the fake folder only. */
function fakeSpawner(extra: Parameters<typeof createHostSpawnerForTests>[0] = {}): HostSpawner {
  const folders = allBinariesIn(fake.dir);
  return createHostSpawnerForTests({ binaryFolders: folders, ...extra });
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe("deadlines (§15.6 timeouts table)", () => {
  it("holds the exact §15.6 deadline for every named call", () => {
    expect(SPAWN_KINDS.docker.deadlineMs).toBe(30_000);
    expect(SPAWN_KINDS["docker-quiesce-info"].deadlineMs).toBe(10_000);
    expect(SPAWN_KINDS["docker-load"].deadlineMs).toBe(120_000);
    expect(SPAWN_KINDS["docker-pull"].deadlineMs).toBe(300_000);
    expect(SPAWN_KINDS["colima-start"].deadlineMs).toBe(180_000);
    expect(SPAWN_KINDS["colima-stop"].deadlineMs).toBe(60_000);
    expect(SPAWN_KINDS["colima-delete"].deadlineMs).toBe(60_000);
    expect(SPAWN_KINDS["colima-ssh"].deadlineMs).toBe(60_000);
    expect(SPAWN_KINDS["colima-ssh-search"].deadlineMs).toBe(180_000);
    for (const spec of Object.values(SPAWN_KINDS)) expect(spec.deadlineMs).toBeGreaterThan(0);
  });

  it("a test override can only shorten a deadline: longer, zero, negative and non-finite values keep the §15.6 value", () => {
    expect(effectiveDeadlineMs("docker", 200)).toBe(200);
    expect(effectiveDeadlineMs("docker", undefined)).toBe(30_000);
    for (const ignored of [30_000, 10_000_000, 0, -5, Number.NaN, Number.POSITIVE_INFINITY]) expect(effectiveDeadlineMs("docker", ignored)).toBe(30_000);
    expect(effectiveDeadlineMs("docker-pull", 10_000_000)).toBe(300_000);
    expect(effectiveDeadlineMs("colima-ssh-search", 1_000_000)).toBe(180_000);
  });

  it.skipIf(isWin)("a shorter override cuts a hung call at the shorter deadline", async () => {
    const docker = await fake.write("docker", [], { match: [], hang: true });
    const spawner = fakeSpawner({ shorterDeadlinesMs: { docker: 200 } });
    const started = Date.now();
    const outcome = await spawner.run({ kind: "docker", file: docker, args: ["info"], cwd: "/" });
    expect(outcome).toMatchObject({ kind: "timeout", deadlineMs: 200 });
    expect(Date.now() - started).toBeLessThan(5_000);
  });
});

describe("test seams stay out of production (A15.2)", () => {
  it("no file under src/ calls the test factory", async () => {
    const root = fileURLToPath(new URL("../src/", import.meta.url));
    const files = (await readdir(root, { recursive: true })).filter((file) => file.endsWith(".ts") && !file.endsWith(join("sandbox", "host-spawn.ts")));
    const offenders: string[] = [];
    for (const file of files) if ((await readFile(join(root, file), "utf8")).includes("createHostSpawnerForTests")) offenders.push(file);
    expect(files.length).toBeGreaterThan(50);
    expect(offenders).toEqual([]);
  });

  it.skipIf(isWin)("createHostSpawner ignores fake folders and deadlines smuggled in at runtime", async () => {
    const planted = await fake.write("docker", []);
    const smuggled = { projectRoots: [], binaryFolders: { docker: [fake.dir] }, shorterDeadlinesMs: { docker: 1 } } as HostSpawnerOptions;
    expect(createHostSpawner(smuggled).resolve("docker")).not.toBe(planted);
  });
});

describe.skipIf(isWin)("runtime checks before spawning (Inv 1)", () => {
  it("a binary outside the allowlist throws", async () => {
    const spawner = fakeSpawner();
    expect(() => spawner.resolve("sh" as SpawnBinary)).toThrow(/not a binary freevibe may start/);
    expect(() => spawner.resolve("node" as SpawnBinary)).toThrow(/not a binary freevibe may start/);
  });

  it("a file that is not the kind's resolved binary throws, with nothing spawned", async () => {
    const docker = await fake.write("docker", []);
    const colima = await fake.write("colima", []);
    const spawner = fakeSpawner();
    await expect(() => spawner.run({ kind: "docker", file: "/bin/sh", args: ["-c", "true"], cwd: "/" })).toThrow(/not the resolved docker binary/);
    // The colima binary is allowlisted, but not for a docker call.
    await expect(() => spawner.run({ kind: "docker", file: colima, args: [], cwd: "/" })).toThrow(/not the resolved docker binary/);
    await expect(() => spawner.run({ kind: "nope" as "docker", file: docker, args: [], cwd: "/" })).toThrow(/not a known spawn kind/);
    expect(await fake.calls()).toEqual([]);
  });

  it("a cwd other than / throws, with nothing spawned", async () => {
    const docker = await fake.write("docker", []);
    const spawner = fakeSpawner();
    for (const cwd of [home, "/tmp", "", ".", "//", "/."]) {
      await expect(() => spawner.run({ kind: "docker", file: docker, args: ["info"], cwd })).toThrow(/start in "\/" only/);
    }
    expect(await fake.calls()).toEqual([]);
  });

  it("a fake docker first on PATH is not used; the resolved docker runs with cwd / and shell off", async () => {
    const onPath = await createFakeBin();
    try {
      await onPath.write("docker", [], { match: [], stdout: "from PATH" });
      const savedPath = process.env.PATH;
      process.env.PATH = `${onPath.dir}:${savedPath ?? ""}`;
      try {
        const docker = await fake.write("docker", [], { match: [], stdout: "from fixed folder" });
        const spawner = fakeSpawner();
        expect(spawner.resolve("docker")).toBe(docker);
        const outcome = await spawner.run({ kind: "docker", file: docker, args: ["info", "a b;c"], cwd: "/" });
        expect(outcome.kind === "exit" && outcome.stdout).toBe("from fixed folder");
        const [call] = await fake.calls();
        expect(call?.cwd).toBe("/");
        // shell: false — the argument with a space and a semicolon arrives as one argv element.
        expect(call?.argv).toEqual(["info", "a b;c"]);
        expect(await onPath.calls()).toEqual([]);
        // The production spawner never resolves into a PATH folder either (resolution only; nothing is spawned).
        const production = createHostSpawner({ projectRoots: [] });
        for (const binary of ["docker", "colima", "limactl", "lsof", "cp", "ps"] as const) {
          const resolved = production.resolve(binary);
          if (resolved !== undefined) expect(POSIX_BINARY_FOLDERS[binary].some((folder) => resolved.startsWith(`${folder}/`))).toBe(true);
          expect(resolved?.startsWith(onPath.dir) ?? false).toBe(false);
        }
      } finally {
        process.env.PATH = savedPath;
      }
    } finally {
      await onPath.cleanup();
    }
  });

  it("a binary whose realpath is inside the work root, the sandboxes folder or a project is not resolved", async () => {
    const planted = await fake.write("docker", []);
    const workBin = join(`${home}-work`, "bin");
    const sandboxBin = join(home, "sandboxes", "bin");
    for (const folder of [workBin, sandboxBin]) {
      await mkdir(folder, { recursive: true });
      await copyFile(planted, join(folder, "docker"));
      await chmod(join(folder, "docker"), 0o755);
      expect(createHostSpawnerForTests({ binaryFolders: { docker: [folder] } }).resolve("docker")).toBeUndefined();
    }
    // A link elsewhere whose realpath is inside the work root is refused too.
    const linkDir = join(home, "links");
    await mkdir(linkDir);
    await symlink(join(workBin, "docker"), join(linkDir, "docker"));
    expect(createHostSpawnerForTests({ binaryFolders: { docker: [linkDir] } }).resolve("docker")).toBeUndefined();
    // A binary inside a project root the caller names is refused; the same file is fine otherwise.
    expect(createHostSpawnerForTests({ binaryFolders: { docker: [fake.dir] }, projectRoots: [fake.dir] }).resolve("docker")).toBeUndefined();
    expect(createHostSpawnerForTests({ binaryFolders: { docker: [fake.dir] } }).resolve("docker")).toBe(planted);
    await rm(`${home}-work`, { recursive: true, force: true });
  });

  it("a relative folder is never searched", async () => {
    await fake.write("docker", []);
    expect(createHostSpawnerForTests({ binaryFolders: { docker: ["bin", "./bin"] } }).resolve("docker")).toBeUndefined();
  });
});

describe("Windows resolution (§15.6, §15.17; resolution only, nothing spawned)", () => {
  const keys = ["ProgramFiles", "SystemRoot"] as const;
  let saved: (string | undefined)[];
  beforeEach(() => {
    saved = keys.map((key) => process.env[key]);
  });
  afterEach(() => {
    keys.forEach((key, index) => {
      const value = saved[index];
      if (value === undefined) Reflect.deleteProperty(process.env, key);
      else process.env[key] = value;
    });
  });

  it("the production spawner reads %ProgramFiles% for docker's folder and gives the child SystemRoot", () => {
    process.env.ProgramFiles = "C:\\Program Files";
    process.env.SystemRoot = "D:\\Win";
    const env = createHostSpawner({ platform: "win32", projectRoots: [] }).envFor("docker");
    expect(env.PATH).toBe("C:\\Program Files\\Docker\\Docker\\resources\\bin");
    expect(env.SystemRoot).toBe("D:\\Win");
    expect(Object.keys(env).sort()).toEqual(["DOCKER_CONFIG", "HOME", "PATH", "SystemRoot"]);
  });

  it("a relative %ProgramFiles% or %SystemRoot% is never used", () => {
    process.env.ProgramFiles = "Program Files";
    process.env.SystemRoot = "Windows";
    const env = createHostSpawner({ platform: "win32", projectRoots: [] }).envFor("docker");
    expect(env.PATH).toBe("");
    expect(env.SystemRoot).toBe("C:\\Windows");
  });
});

describe.skipIf(isWin)("env from scratch (§15.6)", () => {
  it("HOME is the real home from the user database, not $HOME", () => {
    const savedHomeVar = process.env.HOME;
    process.env.HOME = "/tmp/not-the-real-home";
    try {
      expect(fakeSpawner().envFor("docker").HOME).toBe(userInfo().homedir);
    } finally {
      process.env.HOME = savedHomeVar;
    }
  });

  it("docker gets exactly PATH, HOME and DOCKER_CONFIG; only a P8 canary may be added", async () => {
    const docker = await fake.write("docker", []);
    const colima = await fake.write("colima", []);
    const spawner = fakeSpawner();
    expect(spawner.envFor("docker")).toEqual({ PATH: "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin", HOME: expect.any(String), DOCKER_CONFIG: join(home, "sandboxes", "docker-config") });
    await spawner.run({ kind: "docker", file: docker, args: [], cwd: "/", extraEnv: { FV_CANARY_abc123: "x1" } });
    const [call] = await fake.calls();
    expect(Object.keys(call?.env ?? {}).sort()).toEqual(["DOCKER_CONFIG", "FV_CANARY_abc123", "HOME", "PATH"]);
    expect(call?.env.DOCKER_CONFIG).toBe(join(home, "sandboxes", "docker-config"));
    await expect(() => spawner.run({ kind: "docker", file: docker, args: [], cwd: "/", extraEnv: { DOCKER_HOST: "tcp://x:2375" } })).toThrow(/not a P8 canary/);
    await expect(() => spawner.run({ kind: "docker", file: docker, args: [], cwd: "/", extraEnv: { FV_CANARY_abc123: "a b" } })).toThrow(/not a P8 canary/);
    await mkdir(spawner.colimaHome);
    await expect(() => spawner.run({ kind: "colima", file: colima, args: [], cwd: "/", extraEnv: { FV_CANARY_abc123: "x1" } })).toThrow(/Only a docker call/);
  });
});

describe.skipIf(isWin)("own Colima home guard (A15.1 A-HOME)", () => {
  it("refuses colima while ~/.freevibe/colima is missing, then runs it with COLIMA_HOME set", async () => {
    const colima = await fake.write("colima", []);
    const spawner = fakeSpawner();
    await expect(() => spawner.run({ kind: "colima", file: colima, args: ["list"], cwd: "/" })).toThrow(/COLIMA_HOME .* missing or is a symlink/);
    expect(await fake.calls()).toEqual([]);
    await mkdir(spawner.colimaHome);
    await spawner.run({ kind: "colima", file: colima, args: ["list"], cwd: "/" });
    const [call] = await fake.calls();
    expect(call?.env).toEqual({ PATH: expect.any(String), HOME: expect.any(String), DOCKER_CONFIG: join(home, "sandboxes", "docker-config"), COLIMA_HOME: join(home, "colima") });
  });

  it("refuses colima when ~/.freevibe/colima is a symlink (even to a real folder)", async () => {
    const colima = await fake.write("colima", []);
    const target = join(home, "elsewhere");
    await mkdir(target);
    await symlink(target, join(home, "colima"));
    const spawner = fakeSpawner();
    await expect(() => spawner.run({ kind: "colima-start", file: colima, args: ["start"], cwd: "/" })).toThrow(/missing or is a symlink/);
    expect(await fake.calls()).toEqual([]);
  });

  it("refuses limactl unless both the Colima home and its _lima folder are real folders; sets LIMA_HOME", async () => {
    const limactl = await fake.write("limactl", []);
    const spawner = fakeSpawner();
    await mkdir(spawner.colimaHome);
    await expect(() => spawner.run({ kind: "limactl", file: limactl, args: ["list"], cwd: "/" })).toThrow(/LIMA_HOME .* missing/);
    await mkdir(join(spawner.colimaHome, "_lima"));
    await spawner.run({ kind: "limactl", file: limactl, args: ["list"], cwd: "/" });
    const [call] = await fake.calls();
    expect(call?.env.LIMA_HOME).toBe(join(home, "colima", "_lima"));
    expect(call?.env.COLIMA_HOME).toBeUndefined();
  });
});

describe.skipIf(isWin)("hard deadlines kill the whole process group (A-TIMEOUT)", () => {
  it("a hung call returns timeout near its deadline and its grandchild dies with it", async () => {
    const docker = await fake.write("docker", [], { match: [], hang: true, grandchild: true, stdout: "partial" });
    // 1,500 ms: long enough for the fake to start and log its grandchild even on a loaded machine.
    const spawner = fakeSpawner({ shorterDeadlinesMs: { "docker-quiesce-info": 1_500 } });
    const started = Date.now();
    const outcome = await spawner.run({ kind: "docker-quiesce-info", file: docker, args: ["info"], cwd: "/" });
    const elapsed = Date.now() - started;
    expect(outcome.kind).toBe("timeout");
    expect(outcome.kind === "timeout" && outcome.deadlineMs).toBe(1_500);
    expect(elapsed).toBeGreaterThanOrEqual(1_490);
    expect(elapsed).toBeLessThan(5_000);
    const [call] = await fake.calls();
    expect(call?.grandchildPid).toBeTypeOf("number");
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(pidAlive(call?.pid ?? 0)).toBe(false);
    expect(pidAlive(call?.grandchildPid ?? 0)).toBe(false);
  });

  it("a call whose program exits while a survivor holds its pipes returns without waiting for the survivor", async () => {
    const docker = await fake.write("docker", [], { match: [], grandchild: true, stdout: "done" });
    const spawner = fakeSpawner();
    const started = Date.now();
    const outcome = await spawner.run({ kind: "docker", file: docker, args: ["info"], cwd: "/" });
    expect(outcome.kind).toBe("exit");
    expect(outcome.kind === "exit" && outcome.code).toBe(0);
    expect(outcome.kind === "exit" && outcome.stdout).toBe("done");
    expect(Date.now() - started).toBeLessThan(5_000);
    const [call] = await fake.calls();
    // A normal exit never kills the group: a daemon the program started (colima's host agent) lives on.
    expect(pidAlive(call?.grandchildPid ?? 0)).toBe(true);
    if (pidAlive(call?.grandchildPid ?? 0)) process.kill(call?.grandchildPid ?? 0, "SIGKILL");
  });

  it("an abort kills the group and returns aborted", async () => {
    const docker = await fake.write("docker", [], { match: [], hang: true, grandchild: true });
    const spawner = fakeSpawner();
    const controller = new AbortController();
    const pending = spawner.run({ kind: "docker-attach", file: docker, args: ["start", "-a", "x"], cwd: "/", signal: controller.signal });
    // Abort only once the fake runs and its grandchild exists, however slow node's start-up is.
    const [call] = await waitForCalls(fake, 1);
    expect(call?.grandchildPid).toBeTypeOf("number");
    controller.abort();
    const outcome = await pending;
    expect(outcome.kind).toBe("aborted");
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(pidAlive(call?.grandchildPid ?? 0)).toBe(false);
  });

  it("streams output and caps what it keeps", async () => {
    const docker = await fake.write("docker", [], { match: [], stdout: "x".repeat(5_000) });
    const chunks: Buffer[] = [];
    const outcome = await fakeSpawner().run({ kind: "docker", file: docker, args: [], cwd: "/", maxOutputBytes: 100, onOutput: (_stream, chunk) => chunks.push(chunk) });
    expect(outcome.kind === "exit" && outcome.stdout.length).toBe(100);
    expect(outcome.kind === "exit" && outcome.truncated).toBe(true);
    expect(Buffer.concat(chunks).length).toBe(5_000);
  });

  it("an already-aborted call starts nothing", async () => {
    const docker = await fake.write("docker", []);
    const controller = new AbortController();
    controller.abort();
    const outcome = await fakeSpawner().run({ kind: "docker", file: docker, args: [], cwd: "/", signal: controller.signal });
    expect(outcome.kind).toBe("aborted");
    await sleep(300);
    expect(await fake.calls()).toEqual([]);
  });

  it("a program that exits just before its deadline is an exit, even while a survivor holds its pipes", async () => {
    const deadlineMs = 1_200;
    // The fake exits 1,000 ms after the call starts: its deadline falls inside the 250 ms pipe drain.
    const docker = await fake.write("docker", [], { match: [], grandchild: true, stdout: "done", exitAtMs: Date.now() + 1_000 });
    const outcome = await fakeSpawner({ shorterDeadlinesMs: { docker: deadlineMs } }).run({ kind: "docker", file: docker, args: [], cwd: "/" });
    expect(outcome).toMatchObject({ kind: "exit", code: 0, stdout: "done" });
    const [call] = await fake.calls();
    expect(pidAlive(call?.grandchildPid ?? 0)).toBe(true);
    if (pidAlive(call?.grandchildPid ?? 0)) process.kill(call?.grandchildPid ?? 0, "SIGKILL");
  });

  it("a non-zero exit is reported with its code", async () => {
    const docker = await fake.write("docker", [], { match: [], exitCode: 3, stderr: "boom" });
    const outcome = await fakeSpawner().run({ kind: "docker", file: docker, args: [], cwd: "/" });
    expect(outcome).toMatchObject({ kind: "exit", code: 3, stderr: "boom" });
  });
});
