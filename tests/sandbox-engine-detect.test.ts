/**
 * Engine detection (spec §15.2, §15.17, §15.15 Invariant 8): no new runtime dependencies; Linux and
 * Windows are «sin verificar» and never above grade `attended`; unattended work refuses there; a missing
 * engine exits 5 with nothing spawned but detection; x64 is `unsupported-arch` with nothing spawned.
 * Sockets and installed apps are injected; docker is a fake binary or a recording stub.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHostSpawnerForTests, type HostSpawner, type HostSpawnRequest, type SpawnBinary, type SpawnOutcome } from "../src/agent/sandbox/host-spawn.js";
import { detectEngine, gradeCeilingFor, preStartExitCode, unattendedRefusal, UNVERIFIED_LABEL, type DetectDeps } from "../src/agent/sandbox/engine/detect.js";
import { allBinariesIn, createFakeBin, type FakeBinFolder } from "./helpers/fake-docker.js";

const isWin = process.platform === "win32";
const HOME = "/h";
const FV_HOME = "/h/.freevibe";
const INFO = fileURLToPath(new URL("./fixtures/sandbox-engine/docker-info.json", import.meta.url));

interface Stub {
  readonly spawner: HostSpawner;
  readonly calls: HostSpawnRequest[];
}

/** A spawner that never starts anything: it records requests and answers `docker info` from the fixture. */
async function stubSpawner(answer: "info" | "fail" = "info", securityOptions?: readonly string[]): Promise<Stub> {
  const recorded = await readFile(INFO, "utf8");
  const info = securityOptions === undefined ? recorded : JSON.stringify({ ...(JSON.parse(recorded) as object), SecurityOptions: securityOptions });
  const calls: HostSpawnRequest[] = [];
  const spawner: HostSpawner = {
    resolve: (binary: SpawnBinary) => (binary === "docker" ? "C:\\Program Files\\Docker\\Docker\\resources\\bin\\docker.exe" : undefined),
    envFor: () => ({}),
    colimaHome: join(FV_HOME, "colima"),
    run: async (request): Promise<SpawnOutcome> => {
      calls.push(request);
      return answer === "info"
        ? { kind: "exit", code: 0, signal: null, stdout: info, stderr: "", truncated: false, ms: 1 }
        : { kind: "exit", code: 1, signal: null, stdout: "", stderr: "Cannot connect", truncated: false, ms: 1 };
    },
  };
  return { spawner, calls };
}

function deps(spawner: HostSpawner, overrides: Partial<DetectDeps> & { sockets?: readonly string[]; files?: readonly string[] } = {}): DetectDeps & { probed: string[] } {
  const probed: string[] = [];
  const sockets = new Set(overrides.sockets ?? []);
  const files = new Set(overrides.files ?? []);
  return {
    platform: "darwin",
    arch: "arm64",
    spawner,
    home: HOME,
    freevibeHome: FV_HOME,
    isSocket: async (file) => (probed.push(file), sockets.has(file)),
    exists: async (file) => (probed.push(file), files.has(file)),
    probed,
    ...overrides,
  };
}

describe("no new runtime dependencies (Inv 8)", () => {
  it("package.json dependencies are unchanged", async () => {
    const pkg = JSON.parse(await readFile(fileURLToPath(new URL("../package.json", import.meta.url)), "utf8")) as { dependencies: Record<string, string> };
    expect(pkg.dependencies).toEqual({ yaml: "^2.9.1", zod: "^4.6.7" });
  });
});

describe("x64 refuses before anything else (§15.2, §15.6)", () => {
  for (const platform of ["darwin", "linux", "win32"] as const) {
    it(`${platform} x64 → unsupported-arch, nothing spawned and no socket probed`, async () => {
      const stub = await stubSpawner();
      const d = deps(stub.spawner, { platform, arch: "x64", sockets: ["/var/run/docker.sock"] });
      const result = await detectEngine(d);
      expect(result).toEqual({ ok: false, failure: { kind: "unsupported-arch", arch: "x64" }, candidates: [] });
      expect(stub.calls).toEqual([]);
      expect(d.probed).toEqual([]);
      if (!result.ok) expect(preStartExitCode(result.failure)).toBe(5);
    });
  }
});

describe("Linux and Windows: «sin verificar», grade at most attended, no unattended runs (Inv 8)", () => {
  it.skipIf(isWin)("linux: Docker Engine is container-host-kernel, attended, unverified", async () => {
    const stub = await stubSpawner();
    const result = await detectEngine(deps(stub.spawner, { platform: "linux", sockets: ["/var/run/docker.sock"] }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.engine).toMatchObject({ kind: "docker-engine", tier: "container-host-kernel", gradeCeiling: "attended", verified: false });
    expect(result.engine.labels).toContainEqual(UNVERIFIED_LABEL);
    expect(UNVERIFIED_LABEL.es).toContain("sin verificar");
    expect(result.engine.endpoint?.socket).toBe("unix:///var/run/docker.sock");
    expect(unattendedRefusal(result.engine, "linux")).toEqual({ kind: "unattended-unavailable", why: "platform" });
    expect(stub.calls.map((call) => call.args)).toEqual([["-H", "unix:///var/run/docker.sock", "info", "--format", "{{json .}}"]]);
  });

  it.skipIf(isWin)("linux rootless: the $XDG_RUNTIME_DIR socket is a candidate too, and the endpoint says rootless", async () => {
    const stub = await stubSpawner("info", ["name=seccomp,profile=builtin", "name=rootless", "name=cgroupns"]);
    const result = await detectEngine(deps(stub.spawner, { platform: "linux", xdgRuntimeDir: "/run/user/1000", sockets: ["/run/user/1000/docker.sock"] }));
    expect(result.ok && result.engine.endpoint?.socket).toBe("unix:///run/user/1000/docker.sock");
    expect(result.ok && result.engine.endpoint?.rootless).toBe(true);
    const rootful = await detectEngine(deps((await stubSpawner()).spawner, { platform: "linux", sockets: ["/var/run/docker.sock"] }));
    expect(rootful.ok && rootful.engine.endpoint?.rootless).toBe(false);
    // rootless is a Linux-only field: macOS endpoints never carry it.
    const mac = await detectEngine(deps((await stubSpawner("info", ["name=rootless"])).spawner, { sockets: [join(HOME, ".orbstack", "run", "docker.sock")] }));
    expect(mac.ok && mac.engine.endpoint !== undefined && "rootless" in mac.engine.endpoint).toBe(false);
  });

  it("win32: Docker Desktop over the named pipe, attended, unverified", async () => {
    const stub = await stubSpawner();
    const result = await detectEngine(deps(stub.spawner, { platform: "win32" }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.engine).toMatchObject({ kind: "docker-desktop", tier: "container-shared-vm", gradeCeiling: "attended", verified: false });
    expect(result.engine.labels).toContainEqual(UNVERIFIED_LABEL);
    expect(unattendedRefusal(result.engine, "win32")).toEqual({ kind: "unattended-unavailable", why: "platform" });
    expect(stub.calls[0]?.args.slice(0, 2)).toEqual(["-H", "npipe:////./pipe/docker_engine"]);
  });

  it("grade auto is impossible off darwin arm64 vm-dedicated, whatever the gate says", () => {
    for (const platform of ["linux", "win32"] as const) {
      for (const tier of ["vm-dedicated", "container-shared-vm", "container-host-kernel"] as const) expect(gradeCeilingFor(tier, platform, "arm64", true)).toBe("attended");
    }
    expect(gradeCeilingFor("vm-dedicated", "darwin", "x64", true)).toBe("attended");
    expect(gradeCeilingFor("container-shared-vm", "darwin", "arm64", true)).toBe("attended");
    expect(gradeCeilingFor("vm-dedicated", "darwin", "arm64", false)).toBe("attended");
    expect(gradeCeilingFor("vm-dedicated", "darwin", "arm64", true)).toBe("auto");
  });
});

describe("a missing engine → exit 5, nothing spawned but detection (Inv 8)", () => {
  for (const platform of ["linux", "darwin"] as const) {
    it(`${platform}: no socket, no app → no-engine and 0 spawns`, async () => {
      const stub = await stubSpawner();
      const result = await detectEngine(deps(stub.spawner, { platform }));
      expect(result.ok ? undefined : result.failure).toEqual({ kind: "no-engine" });
      if (!result.ok) expect(preStartExitCode(result.failure)).toBe(5);
      expect(stub.calls).toEqual([]);
    });
  }

  it("an engine that does not answer is skipped and the result is no-engine (exit 5)", async () => {
    const stub = await stubSpawner("fail");
    const result = await detectEngine(deps(stub.spawner, { platform: "linux", sockets: ["/var/run/docker.sock"] }));
    expect(result).toEqual({ ok: false, failure: { kind: "no-engine" }, candidates: [{ kind: "docker-engine", tier: "container-host-kernel", status: "no-answer" }] });
  });

  it("darwin: an installed but stopped engine is engine-stopped (card C7), still exit 5 and 0 spawns", async () => {
    const stub = await stubSpawner();
    const result = await detectEngine(deps(stub.spawner, { files: ["/Applications/Docker.app"] }));
    expect(result.ok ? undefined : result.failure).toEqual({ kind: "engine-stopped", engine: "docker-desktop" });
    if (!result.ok) expect(preStartExitCode(result.failure)).toBe(5);
    expect(stub.calls).toEqual([]);
  });

  it("folder and busy refusals are preconditions (exit 2), not unavailability", () => {
    expect(preStartExitCode({ kind: "folder", reason: "home" })).toBe(2);
    expect(preStartExitCode({ kind: "vm-busy", runId: "r1" })).toBe(2);
    expect(preStartExitCode({ kind: "remote-engine" })).toBe(5);
  });
});

describe.skipIf(isWin)("macOS detection order (§15.2)", () => {
  const ownSocket = join(FV_HOME, "colima", "freevibe", "docker.sock");
  const ownYaml = join(FV_HOME, "colima", "freevibe", "colima.yaml");

  it("freevibe's own profile wins over a running default engine, with grade ceiling auto", async () => {
    const stub = await stubSpawner();
    const result = await detectEngine(deps(stub.spawner, { files: [ownYaml], sockets: [ownSocket, join(HOME, ".colima", "default", "docker.sock")] }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.engine).toMatchObject({ kind: "colima-freevibe", tier: "vm-dedicated", gradeCeiling: "auto", verified: true, needsStart: false, labels: [] });
    expect(result.engine.endpoint).toMatchObject({ socket: `unix://${ownSocket}`, engineId: "7531dedc-fe03-4f17-97b5-4953ea1000a2" });
    expect(unattendedRefusal(result.engine, "darwin")).toBeUndefined();
    expect(unattendedRefusal(result.engine, "darwin", false)).toEqual({ kind: "unattended-unavailable", why: "gate-closed" });
    expect(stub.calls).toHaveLength(1);
  });

  it("freevibe's profile that exists but is down needs a start; nothing is spawned", async () => {
    const stub = await stubSpawner();
    const result = await detectEngine(deps(stub.spawner, { files: [ownYaml] }));
    expect(result.ok && result.engine).toMatchObject({ kind: "colima-freevibe", needsStart: true });
    expect(result.ok && result.engine.endpoint).toBeUndefined();
    expect(stub.calls).toEqual([]);
  });

  it("without freevibe's profile, a running Colima default is container-shared-vm and attended", async () => {
    const stub = await stubSpawner();
    const socket = join(HOME, ".colima", "default", "docker.sock");
    const result = await detectEngine(deps(stub.spawner, { sockets: [socket] }));
    expect(result.ok && result.engine).toMatchObject({ kind: "colima-other", tier: "container-shared-vm", gradeCeiling: "attended" });
    if (result.ok) expect(unattendedRefusal(result.engine, "darwin")).toEqual({ kind: "unattended-unavailable", why: "tier" });
  });

  describe.skipIf(isWin)("with a fake docker binary", () => {
    let fake: FakeBinFolder;
    const keys = ["DOCKER_HOST", "DOCKER_CONTEXT", "FREEVIBE_HOME"] as const;
    let saved: (string | undefined)[];
    beforeEach(async () => {
      fake = await createFakeBin();
      saved = keys.map((key) => process.env[key]);
      process.env.DOCKER_HOST = "tcp://203.0.113.9:2375";
      process.env.DOCKER_CONTEXT = "remote";
      // A scratch FREEVIBE_HOME (never created): the spawner only derives DOCKER_CONFIG and the forbidden roots from it.
      process.env.FREEVIBE_HOME = join(fake.dir, "..", "fvhome");
    });
    afterEach(async () => {
      keys.forEach((key, index) => {
        const value = saved[index];
        if (value === undefined) Reflect.deleteProperty(process.env, key);
        else process.env[key] = value;
      });
      await fake.cleanup();
    });

    it("DOCKER_HOST and DOCKER_CONTEXT are ignored: only the local socket is asked, with -H", async () => {
      await fake.write("docker", [{ match: ["info"], stdout: await readFile(INFO, "utf8") }]);
      const folders = allBinariesIn(fake.dir);
      const spawner = createHostSpawnerForTests({ binaryFolders: folders });
      const socket = join(HOME, ".orbstack", "run", "docker.sock");
      const result = await detectEngine(deps(spawner, { sockets: [socket] }));
      expect(result.ok && result.engine.kind).toBe("orbstack");
      const calls = await fake.calls();
      expect(calls).toHaveLength(1);
      expect(calls[0]?.argv.slice(0, 2)).toEqual(["-H", `unix://${socket}`]);
      expect(Object.keys(calls[0]?.env ?? {}).sort()).toEqual(["DOCKER_CONFIG", "HOME", "PATH"]);
    });
  });
});
