/**
 * Engine client (spec §15.6, §15.15 Invariant 2, A15.1): docker-cli.ts, colima.ts, image.ts and the
 * zod schemas in inspect-schema.ts, all against fake binaries and the S17-derived fixtures in
 * tests/fixtures/sandbox-engine/. The real docker and colima are never started.
 */
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { IMAGE_PIN } from "../src/agent/sandbox/gate.js";
import { createHostSpawnerForTests, type HostSpawner } from "../src/agent/sandbox/host-spawn.js";
import {
  colimaPaths,
  createColima,
  FW_ONLINE_RULES,
  FW_PULL_RULES,
  FW_RULES,
  isUsablePid,
  limactlListSchema,
  overrideHolds,
  profileStatus,
  readPidFile,
  startArgs,
  writeVmConfig,
  type Colima,
  type LimactlInstance,
} from "../src/agent/sandbox/engine/colima.js";
import { createDockerCli, localEngineSocket, lostReasonFor, type SocketContext } from "../src/agent/sandbox/engine/docker-cli.js";
import { checkPinnedImage, fileSha256, isAcceptedImageId, loadTarball, PINNED_PULL_REFERENCE, pullPinnedImage, saveTarball, TREE_CMD, treeHashMatches } from "../src/agent/sandbox/engine/image.js";
import {
  containerInspectOutputSchema,
  dockerInfoSchema,
  engineMeetsMinimums,
  imageInspectOutputSchema,
  isRootless,
  kernelVersion,
  psEntrySchema,
  psLabels,
  runcVersion,
  versionAtLeast,
} from "../src/agent/sandbox/engine/inspect-schema.js";
import { allBinariesIn, createFakeBin, type FakeBinFolder, type FakeReply } from "./helpers/fake-docker.js";

const isWin = process.platform === "win32";
const FIXTURES = fileURLToPath(new URL("./fixtures/sandbox-engine/", import.meta.url));
const fixture = (name: string): Promise<string> => readFile(join(FIXTURES, name), "utf8");
const SOCKET = "unix:///var/run/docker.sock" as const;

let fake: FakeBinFolder;
let home: string;
let saved: Record<string, string | undefined>;
const LEAKY_ENV = {
  DOCKER_HOST: "tcp://203.0.113.9:2375",
  DOCKER_CONTEXT: "remote",
  GROQ_API_KEY: "gsk_test_never_leaks",
  OPENROUTER_API_KEY: "sk-or-test-never-leaks",
  GEMINI_API_KEY: "test-gemini-never-leaks",
} as const;

beforeEach(async () => {
  fake = await createFakeBin();
  home = join(await realpath(await mkdtemp(join(tmpdir(), "fv-ec-home-"))), "fvhome");
  await mkdir(home);
  saved = Object.fromEntries(["FREEVIBE_HOME", ...Object.keys(LEAKY_ENV)].map((key) => [key, process.env[key]]));
  process.env.FREEVIBE_HOME = home;
  Object.assign(process.env, LEAKY_ENV);
});

afterEach(async () => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) Reflect.deleteProperty(process.env, key);
    else process.env[key] = value;
  }
  await fake.cleanup();
  await rm(join(home, ".."), { recursive: true, force: true });
});

type TestOptions = Parameters<typeof createHostSpawnerForTests>[0];

function fakeSpawner(options: TestOptions = {}): HostSpawner {
  const folders = allBinariesIn(fake.dir);
  return createHostSpawnerForTests({ binaryFolders: folders, ...options });
}

async function dockerWith(replies: readonly FakeReply[], options: TestOptions = {}) {
  const file = await fake.write("docker", replies);
  const spawner = fakeSpawner(options);
  return { spawner, docker: createDockerCli(spawner, file, SOCKET) };
}

describe("zod schemas parse the recorded engine output", () => {
  it("docker info: ID, OS, kernel and runc from the S17 record meet the gate minimums", async () => {
    const info = dockerInfoSchema.parse(JSON.parse(await fixture("docker-info.json")));
    expect(info.ID).toBe("7531dedc-fe03-4f17-97b5-4953ea1000a2");
    expect(kernelVersion(info)).toBe("6.8.0-117");
    expect(runcVersion(info)).toBe("1.3.5");
    expect(engineMeetsMinimums(info)).toBe(true);
    expect(engineMeetsMinimums({ ...info, RuncCommit: { ID: "v1.3.4-0-gabc" } })).toBe(false);
    expect(engineMeetsMinimums({ ...info, KernelVersion: "6.8.0-116-generic" })).toBe(false);
    expect(engineMeetsMinimums({ ...info, OSType: "windows" })).toBe(false);
  });

  it("docker info: a missing field, a wrong type or a server error fails closed", async () => {
    const raw = JSON.parse(await fixture("docker-info.json")) as Record<string, unknown>;
    expect(dockerInfoSchema.safeParse({ ...raw, ID: undefined }).success).toBe(false);
    expect(dockerInfoSchema.safeParse({ ...raw, KernelVersion: 6 }).success).toBe(false);
    expect(dockerInfoSchema.safeParse({ ...raw, RuncCommit: {} }).success).toBe(false);
    expect(dockerInfoSchema.safeParse({ ...raw, ServerErrors: ["Cannot connect to the Docker daemon"] }).success).toBe(false);
    expect(dockerInfoSchema.safeParse({ ...raw, NewFieldFromAFutureEngine: { x: 1 } }).success).toBe(true);
    // The fresh-VM check reads the counts: they must be there, as non-negative integers.
    expect(dockerInfoSchema.safeParse({ ...raw, Containers: undefined }).success).toBe(false);
    expect(dockerInfoSchema.safeParse({ ...raw, Images: "0" }).success).toBe(false);
    expect(dockerInfoSchema.safeParse({ ...raw, Containers: -1 }).success).toBe(false);
  });

  it("docker info: container and image counts, and rootless from SecurityOptions", async () => {
    const info = dockerInfoSchema.parse(JSON.parse(await fixture("docker-info.json")));
    expect([info.Containers, info.Images]).toEqual([0, 1]);
    expect(isRootless(info)).toBe(false);
    expect(isRootless({ ...info, SecurityOptions: ["name=seccomp,profile=builtin", "name=rootless"] })).toBe(true);
    expect(isRootless({ ...info, SecurityOptions: null })).toBe(false);
  });

  it("container inspect: the §15.6 step-3 fields, exactly one element", async () => {
    const [container] = containerInspectOutputSchema.parse(JSON.parse(await fixture("container-inspect.json")));
    expect(container?.HostConfig.NetworkMode).toBe("none");
    expect(container?.HostConfig.CapDrop).toEqual(["ALL"]);
    expect(container?.HostConfig.Mounts?.map((mount) => mount.Target)).toEqual(["/work", "/run/fv"]);
    expect(container?.HostConfig.Tmpfs).toEqual({ "/tmp": "rw,nosuid,nodev,noexec,size=256m" });
    expect(container?.Config.Cmd?.slice(0, 3)).toEqual(["/usr/bin/timeout", "-s", "KILL"]);
    expect(container?.Image).toBe(IMAGE_PIN.indexDigest);
    const raw = JSON.parse(await fixture("container-inspect.json")) as unknown[];
    expect(containerInspectOutputSchema.safeParse([...raw, ...raw]).success).toBe(false);
    expect(containerInspectOutputSchema.safeParse([]).success).toBe(false);
  });

  it("image inspect: pulled and loaded images both carry an accepted .Id; RepoDigests is not needed", async () => {
    for (const name of ["image-inspect-pulled.json", "image-inspect-loaded.json"]) {
      const [image] = imageInspectOutputSchema.parse(JSON.parse(await fixture(name)));
      expect(isAcceptedImageId(image?.Id ?? "")).toBe(true);
    }
    const [loaded] = imageInspectOutputSchema.parse(JSON.parse(await fixture("image-inspect-loaded.json")));
    expect(loaded?.RepoDigests).toEqual([]);
    expect(isAcceptedImageId(IMAGE_PIN.arm64ManifestDigest)).toBe(false);
  });

  it("docker ps lines and their labels", async () => {
    const [line] = (await fixture("docker-ps.jsonl")).split("\n");
    const entry = psEntrySchema.parse(JSON.parse(line ?? ""));
    expect(psLabels(entry)).toEqual({ "freevibe.kind": "command", "freevibe.sandbox": "s1" });
  });

  it("limactl list: the recorded port-forward rules satisfy P14 (a); a reordered or partial override does not", async () => {
    const instance = limactlListSchema.parse(JSON.parse(await fixture("limactl-list.json")));
    expect(overrideHolds(instance)).toBe(true);
    const rules = instance.config.portForwards ?? [];
    expect(overrideHolds({ ...instance, config: { ...instance.config, portForwards: rules.slice(4) } })).toBe(false);
    expect(overrideHolds({ ...instance, config: { ...instance.config, hostResolver: { enabled: true } } })).toBe(false);
    expect(overrideHolds({ ...instance, config: { ...instance.config, portForwards: [...rules.slice(0, 1), { ...rules[1], guestIPMustBeZero: true }] } })).toBe(false);
  });

  it("P14 (a): every condition of each ignore rule is required", async () => {
    const instance = limactlListSchema.parse(JSON.parse(await fixture("limactl-list.json")));
    const rules = instance.config.portForwards ?? [];
    const withRule = (index: 0 | 1, change: Record<string, unknown>): LimactlInstance => ({
      ...instance,
      config: { ...instance.config, portForwards: rules.map((rule, at) => (at === index ? { ...rule, ...change } : rule)) },
    });
    for (const index of [0, 1] as const) {
      for (const change of [{ ignore: null }, { ignore: false }, { ignore: undefined }, { proto: "tcp" }, { proto: undefined }, { guestPortRange: [1, 1024] }, { guestPortRange: [2, 65535] }, { guestPortRange: undefined }]) {
        expect(overrideHolds(withRule(index, change))).toBe(false);
      }
    }
    // The 0.0.0.0 rule must say guestIPMustBeZero: false; missing is not enough (Lima fills in true).
    expect(overrideHolds(withRule(1, { guestIPMustBeZero: undefined }))).toBe(false);
    expect(overrideHolds(withRule(0, { guestIP: "0.0.0.0" }))).toBe(false);
    expect(overrideHolds({ ...instance, config: { ...instance.config, hostResolver: { enabled: null } } })).toBe(false);
    expect(overrideHolds({ ...instance, config: { ...instance.config, hostResolver: undefined } })).toBe(false);
    expect(overrideHolds(instance)).toBe(true);
  });

  it("version comparison", () => {
    expect(versionAtLeast("6.8.0-117", "6.8.0-117")).toBe(true);
    expect(versionAtLeast("6.10.0", "6.8.0-117")).toBe(true);
    expect(versionAtLeast("6.8.0", "6.8.0-117")).toBe(false);
    expect(versionAtLeast("1.3.5", "1.3.5")).toBe(true);
    expect(versionAtLeast("1.10.0", "1.3.5")).toBe(true);
    expect(versionAtLeast("garbage", "1.0.0")).toBe(false);
  });
});

describe("local sockets only (§15.6 Sockets, T23)", () => {
  const context: SocketContext = { home: "/h", freevibeHome: "/h/.freevibe", xdgRuntimeDir: "/run/user/1000" };
  it("accepts every §15.6 socket", () => {
    for (const socket of [
      "unix:///h/.freevibe/colima/freevibe/docker.sock",
      "unix:///h/.colima/default/docker.sock",
      "unix:///h/.colima/work-2/docker.sock",
      "unix:///h/.docker/run/docker.sock",
      "unix:///var/run/docker.sock",
      "unix:///h/.orbstack/run/docker.sock",
      "unix:///h/.rd/docker.sock",
      "unix:///run/user/1000/docker.sock",
      "npipe:////./pipe/docker_engine",
    ]) {
      expect(localEngineSocket(socket, context)).toEqual({ ok: true, socket });
    }
  });

  it("refuses tcp://, ssh:// and unknown or disguised paths with remote-engine", () => {
    for (const socket of [
      "tcp://127.0.0.1:2375",
      "tcp://203.0.113.9:2376",
      "ssh://user@host",
      "http://localhost:2375",
      "unix:///tmp/docker.sock",
      "unix://relative/docker.sock",
      "unix:///h/.colima/../.colima/default/docker.sock",
      "unix:///h/.colima/default/sub/docker.sock",
      "unix:///h/.colima/-x/docker.sock",
      "npipe:////remote/pipe/docker_engine",
      "",
    ]) {
      expect(localEngineSocket(socket, context)).toEqual({ ok: false, refusal: "remote-engine" });
    }
  });
});

describe.skipIf(isWin)("docker calls (Inv 2)", () => {
  it("the spawn env is exactly PATH, HOME and DOCKER_CONFIG, with provider keys, DOCKER_HOST and DOCKER_CONTEXT set; -H always passed", async () => {
    const { docker } = await dockerWith([{ match: ["info"], stdout: await fixture("docker-info.json") }]);
    const info = await docker.info();
    expect(info.ok && info.value.ID).toBe("7531dedc-fe03-4f17-97b5-4953ea1000a2");
    await docker.psByLabel("freevibe.sandbox=s1");
    await docker.run(["version"]);
    const calls = await fake.calls();
    expect(calls).toHaveLength(3);
    for (const call of calls) {
      expect(Object.keys(call.env).sort()).toEqual(["DOCKER_CONFIG", "HOME", "PATH"]);
      expect(call.env.DOCKER_CONFIG).toBe(join(home, "sandboxes", "docker-config"));
      expect(call.env.PATH).toBe("/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin");
      expect(JSON.stringify(call.env)).not.toMatch(/never_leaks|never-leaks|tcp:\/\/|remote/);
      expect(call.argv.slice(0, 2)).toEqual(["-H", SOCKET]);
      expect(call.cwd).toBe("/");
    }
    expect(calls[0]?.argv).toEqual(["-H", SOCKET, "info", "--format", "{{json .}}"]);
    expect(calls[1]?.argv).toEqual(["-H", SOCKET, "ps", "-a", "--no-trunc", "--filter", "label=freevibe.sandbox=s1", "--format", "{{json .}}"]);
  });

  it("P8's canary is the only extra key a docker call can carry", async () => {
    const { docker } = await dockerWith([]);
    await docker.run(["create", "x"], { canary: { FV_CANARY_q7w8e9: "1" } });
    const [call] = await fake.calls();
    expect(Object.keys(call?.env ?? {}).sort()).toEqual(["DOCKER_CONFIG", "FV_CANARY_q7w8e9", "HOME", "PATH"]);
  });

  it("inspect output is zod-parsed; malformed output is a parse error that loses the lease", async () => {
    const { docker } = await dockerWith([
      { match: ["inspect", "fv-s1-1"], stdout: await fixture("container-inspect.json") },
      { match: ["inspect", "fv-bad"], stdout: '[{"Id":"x"}]' },
      { match: ["image", "inspect"], stdout: "not json" },
    ]);
    const good = await docker.inspectContainer("fv-s1-1");
    expect(good.ok && good.value.HostConfig.ReadonlyRootfs).toBe(true);
    const bad = await docker.inspectContainer("fv-bad");
    expect(bad.ok ? "" : bad.error.kind).toBe("parse");
    const image = await docker.inspectImage(IMAGE_PIN.indexDigest);
    expect(image.ok ? "" : image.error.kind).toBe("parse");
    if (!bad.ok) expect(lostReasonFor(bad.error)).toBe("docker-error");
  });

  it("names that could be read as options are refused before spawning", async () => {
    const { docker } = await dockerWith([]);
    await expect(() => docker.inspectContainer("--privileged")).rejects.toThrow(/could be read as an option/);
    await expect(() => docker.pull("-q")).rejects.toThrow(/could be read as an option/);
    await expect(() => docker.load("relative.tar")).rejects.toThrow(/absolute path/);
    expect(await fake.calls()).toEqual([]);
  });

  it("a timeout is a docker error named timeout; a non-zero exit is a docker error", async () => {
    const { docker } = await dockerWith([{ match: ["info"], hang: true }, { match: ["ps"], exitCode: 1, stderr: "Cannot connect" }], {
      shorterDeadlinesMs: { "docker-quiesce-info": 200 },
    });
    const started = Date.now();
    const hung = await docker.info({ quiescence: true });
    expect(Date.now() - started).toBeLessThan(3_000);
    expect(hung.ok ? undefined : hung.error).toEqual({ kind: "timeout", deadlineMs: 200 });
    if (!hung.ok) expect(lostReasonFor(hung.error)).toBe("timeout");
    const failed = await docker.psByLabel("freevibe.kind=command");
    expect(failed.ok ? undefined : failed.error).toMatchObject({ kind: "exit", code: 1 });
    if (!failed.ok) expect(lostReasonFor(failed.error)).toBe("docker-error");
  });

  it("each call kind gets its §15.6 deadline", async () => {
    const kinds: string[] = [];
    const file = await fake.write("docker", []);
    const spawner = fakeSpawner();
    const recording: HostSpawner = { ...spawner, run: (request) => (kinds.push(request.kind), spawner.run(request)) };
    const docker = createDockerCli(recording, file, SOCKET);
    await docker.info();
    await docker.info({ quiescence: true });
    await docker.load("/abs/image.tar");
    await docker.save(IMAGE_PIN.indexDigest, "/abs/out.tar");
    await docker.pull(PINNED_PULL_REFERENCE);
    await docker.attach("fv-s1-1");
    await docker.run(["start", "-a", "fv-s1-1"]);
    expect(kinds).toEqual(["docker", "docker-quiesce-info", "docker-load", "docker-save", "docker-pull", "docker-attach", "docker"]);
    expect((await fake.calls())[5]?.argv).toEqual(["-H", SOCKET, "start", "-a", "fv-s1-1"]);
    // The raw call has no deadline choice: a smuggled kind is ignored.
    await docker.run(["info"], { kind: "docker-attach" } as Parameters<typeof docker.run>[1]);
    expect(kinds.at(-1)).toBe("docker");
    await expect(() => docker.attach("--privileged")).rejects.toThrow(/could be read as an option/);
  });

  it("a ps answer with one line that does not parse is a parse error, never a shorter list", async () => {
    const good = (await fixture("docker-ps.jsonl")).split("\n")[0] ?? "";
    const { docker } = await dockerWith([{ match: ["ps"], stdout: `${good}\nCannot connect to the Docker daemon\n` }]);
    const result = await docker.psByLabel("freevibe.kind=command");
    expect(result.ok ? undefined : result.error.kind).toBe("parse");
  });

  it("an abort is a docker error for the lease (fail closed)", () => {
    expect(lostReasonFor({ kind: "aborted" })).toBe("docker-error");
    expect(lostReasonFor({ kind: "refused", detail: "guard" })).toBe("docker-error");
  });
});

describe.skipIf(isWin)("colima (A15.1 A-HOME)", () => {
  it("colima is refused while freevibe's Colima home is missing or a symlink; nothing is spawned", async () => {
    await fake.write("colima", []);
    const spawner = fakeSpawner();
    const colima = createColima(spawner);
    await expect(() => colima.stop()).rejects.toThrow(/missing or is a symlink/);
    await mkdir(join(home, "real"));
    await symlink(join(home, "real"), join(home, "colima"));
    await expect(() => colima.deleteWithData()).rejects.toThrow(/missing or is a symlink/);
    expect(await fake.calls()).toEqual([]);
  });

  it("start writes colima.yaml and override.yaml first, then runs the §15.6 start with COLIMA_HOME set", async () => {
    await fake.write("colima", []);
    const spawner = fakeSpawner();
    const colima = createColima(spawner);
    const workRoot = `${home}-work`;
    const result = await colima.start({ workRoot });
    expect(result.ok).toBe(true);
    const [call] = await fake.calls();
    expect(call?.argv).toEqual([...startArgs({ workRoot })]);
    expect(call?.argv).toContain("--activate=false");
    expect(call?.argv).not.toContain("--ssh-agent");
    expect(call?.argv).not.toContain("--vz-rosetta");
    expect(Object.keys(call?.env ?? {}).sort()).toEqual(["COLIMA_HOME", "DOCKER_CONFIG", "HOME", "PATH"]);
    expect(call?.env.COLIMA_HOME).toBe(join(home, "colima"));
    const paths = colimaPaths(join(home, "colima"));
    const config = parseYaml(await readFile(paths.colimaYaml, "utf8")) as Record<string, unknown>;
    expect(config).toMatchObject({ sshConfig: false, forwardAgent: false, rosetta: false, portForwarder: "none", mounts: [{ location: workRoot, writable: true }] });
    expect((config.network as { dns: string[] }).dns).toEqual(["1.1.1.1", "1.0.0.1"]);
    const provision = config.provision as { mode: string; script: string }[];
    expect(provision.map((entry) => entry.mode)).toEqual(["boot", "dependency", "system"]);
    expect(provision[0]?.script).toContain(FW_RULES);
    expect(provision[0]?.script).toContain(FW_PULL_RULES);
    expect(provision[0]?.script).toContain(FW_ONLINE_RULES);
    expect(parseYaml(await readFile(paths.override, "utf8"))).toEqual({
      portForwards: [
        { guestIP: "127.0.0.1", guestPortRange: [1, 65535], proto: "any", ignore: true },
        { guestIP: "0.0.0.0", guestIPMustBeZero: false, guestPortRange: [1, 65535], proto: "any", ignore: true },
      ],
      hostResolver: { enabled: false },
    });
    expect((await stat(paths.home)).mode & 0o777).toBe(0o700);
    expect((await stat(paths.colimaYaml)).mode & 0o777).toBe(0o600);
  });

  it("colima.yaml and override.yaml equal what S17's write-config wrote (the configuration S17 proved)", async () => {
    // s17-colima.sh write-config only writes files (no colima or docker); HOME points it at a scratch folder.
    const s17Home = join(home, "s17");
    await mkdir(s17Home);
    const script = fileURLToPath(new URL("../scripts/sandbox/s17-colima.sh", import.meta.url));
    execFileSync("/bin/bash", [script, "write-config"], { env: { HOME: s17Home, PATH: "/usr/bin:/bin" }, stdio: "ignore" });
    const s17Paths = colimaPaths(join(s17Home, ".freevibe", "colima"));
    const ours = colimaPaths(join(home, "colima"));
    const diskImage = join(s17Home, "Library", "Caches", "colima", "caches", "b0992ab88f5a3c0c436bbb3065c01466f20dc1dd0eb0a60299d410176f21a1c3");
    await writeVmConfig(ours, { workRoot: join(s17Home, ".freevibe-work"), diskImage });
    const text = await readFile(ours.colimaYaml, "utf8");
    // The provision script now also writes fw-online.nft, which S17's snapshot predates; every other
    // key stays byte-identical. The rule files themselves are asserted in the start test above.
    const withoutProvision = (value: unknown): Record<string, unknown> =>
      Object.fromEntries(Object.entries(value as Record<string, unknown>).filter(([key]) => key !== "provision"));
    expect(withoutProvision(parseYaml(text))).toEqual(withoutProvision(parseYaml(await readFile(s17Paths.colimaYaml, "utf8"))));
    expect(text).toContain("    script: |\n");
    expect(parseYaml(await readFile(ours.override, "utf8"))).toEqual(parseYaml(await readFile(s17Paths.override, "utf8")));
  });

  it("the config files are never written through a planted symlink", async () => {
    const paths = colimaPaths(join(home, "colima"));
    await mkdir(join(home, "colima"));
    await mkdir(join(home, "elsewhere"));
    await symlink(join(home, "elsewhere"), paths.configDir);
    await expect(() => writeVmConfig(paths, { workRoot: `${home}-work` })).rejects.toThrow(/not a real folder/);
    expect(await readdir(join(home, "elsewhere"))).toEqual([]);
  });

  it("firewall swaps, ssh deadlines, VM identity and the mux match use freevibe's own paths", async () => {
    const paths = colimaPaths(join(home, "colima"));
    await mkdir(paths.limaDir, { recursive: true });
    await writeFile(paths.haPid, "15412\n");
    await fake.write("colima", [{ match: ["/proc/sys/kernel/random/boot_id"], stdout: "6f95d7bf-fe56-4fb5-a431-21119e2dba94\n" }]);
    await fake.write("ps", [
      { match: ["lstart="], stdout: "Fri Dec  4 17:08:03 2026   \n" },
      { match: ["pid=,command="], stdout: `  101 ssh: ${paths.sshSock} [mux]\n  102 ssh: /h/.colima/_lima/colima/ssh.sock [mux]\n  103 ssh: ${paths.sshSock} [mux] extra\n` },
    ]);
    const kinds: string[] = [];
    const spawner = fakeSpawner();
    const colima = createColima({ ...spawner, run: (request) => (kinds.push(request.kind), spawner.run(request)) });
    await colima.setFirewall("pull");
    await colima.setFirewall("full");
    await colima.setFirewall("online");
    await colima.ssh(["sudo", "find", "/"], { search: true });
    expect(await colima.readVmIdentity()).toEqual({ hostagentPid: 15412, hostagentStartedAt: "Fri Dec 4 17:08:03 2026", bootId: "6f95d7bf-fe56-4fb5-a431-21119e2dba94" });
    expect(await colima.muxPids()).toEqual({ ok: true, value: [101] });
    const calls = await fake.calls();
    expect(calls[0]?.argv).toEqual(["ssh", "-p", "freevibe", "--", "sudo", "nft", "-f", "/etc/freevibe/fw-pull.nft"]);
    expect(calls[1]?.argv).toEqual(["ssh", "-p", "freevibe", "--", "sudo", "nft", "-f", "/etc/freevibe/fw.nft"]);
    // Online rules are written and applied in one call, so an older VM gets the file too.
    const online = calls.find((call) => call.argv.join(" ").includes("fw-online.nft"));
    expect(online?.argv.slice(0, 6)).toEqual(["ssh", "-p", "freevibe", "--", "sudo", "sh"]);
    expect(String(online?.argv.at(-1))).toContain("nft -f /etc/freevibe/fw-online.nft");
    expect(kinds).toEqual(["colima-ssh", "colima-ssh", "colima-ssh", "colima-ssh-search", "ps", "colima-ssh", "ps"]);
  });

  it("a missing or garbled ha.pid gives no VM identity", async () => {
    const paths = colimaPaths(join(home, "colima"));
    await mkdir(paths.limaDir, { recursive: true });
    const colima = createColima(fakeSpawner());
    expect(await colima.readVmIdentity()).toBeUndefined();
    await writeFile(paths.haPid, "-1; rm -rf /");
    expect(await colima.readHostAgentPid()).toBeUndefined();
  });

  it("pid files: empty, zero, one, garbled, huge or symlinked give no pid; the usernet pid is read from freevibe's home", async () => {
    const paths = colimaPaths(join(home, "colima"));
    await mkdir(join(paths.limaHome, "_networks", "user-v2"), { recursive: true });
    for (const text of ["", "\n", "0", "0\n", "1", "-5", "12a", "1e3", "99999999999", " 4 2 "]) {
      await writeFile(paths.usernetPid, text);
      expect(await readPidFile(paths.usernetPid)).toBeUndefined();
    }
    await writeFile(paths.usernetPid, "15377\n");
    expect(await createColima(fakeSpawner()).readUsernetPid()).toBe(15377);
    expect(paths.usernetPid).toBe(join(home, "colima", "_lima", "_networks", "user-v2", "usernet_user-v2.pid"));
    await writeFile(join(home, "elsewhere.pid"), "15377");
    await rm(paths.usernetPid);
    await symlink(join(home, "elsewhere.pid"), paths.usernetPid);
    expect(await readPidFile(paths.usernetPid)).toBeUndefined();
    expect([0, 1, -1, Number.NaN, 1.5, Number.MAX_SAFE_INTEGER + 2].some(isUsablePid)).toBe(false);
    expect(isUsablePid(2)).toBe(true);
  });

  it("status reads freevibe's row of colima list (absent, stopped, running)", async () => {
    const table = await fixture("colima-list.txt");
    expect(profileStatus(table)).toBe("stopped");
    expect(profileStatus(table.replace("Stopped", "Running"))).toBe("running");
    expect(profileStatus(table.replace("Stopped", "Broken "))).toBe("other");
    expect(profileStatus("PROFILE     STATUS\ndefault     Running\n")).toBe("absent");
    expect(profileStatus("")).toBe("absent");
    await mkdir(join(home, "colima"));
    await fake.write("colima", [{ match: ["list"], stdout: table }]);
    expect(await createColima(fakeSpawner()).status()).toEqual({ ok: true, value: "stopped" });
    const [call] = await fake.calls();
    expect(call?.argv).toEqual(["list"]);
    expect(call?.env.COLIMA_HOME).toBe(join(home, "colima"));
  });

  it("P2 reads lima.yaml and colima.yaml: zod-parsed, never through a symlink, a folder or an oversized file", async () => {
    const paths = colimaPaths(join(home, "colima"));
    await mkdir(paths.limaDir, { recursive: true });
    await mkdir(paths.configDir, { recursive: true });
    await writeFile(paths.limaYaml, await fixture("lima.yaml"));
    await writeFile(paths.colimaYaml, await fixture("colima.yaml"));
    const colima = createColima(fakeSpawner());
    const lima = await colima.readLimaYaml();
    expect(lima.ok && lima.value.mounts).toEqual([{ location: "/w/.freevibe-work/", writable: true }]);
    expect(lima.ok && lima.value.ssh?.forwardAgent).toBe(false);
    expect(lima.ok && [lima.value.rosetta, lima.value.vmOpts]).toEqual([undefined, undefined]);
    expect(await colima.readColimaYaml()).toEqual({ ok: true, value: { rosetta: false, forwardAgent: false } });
    await writeFile(paths.colimaYaml, "rosetta: maybe\n");
    expect(await colima.readColimaYaml()).toMatchObject({ ok: false, reason: "parse" });
    await writeFile(paths.colimaYaml, "rosetta: [unclosed\n");
    expect(await colima.readColimaYaml()).toMatchObject({ ok: false, reason: "parse" });
    await writeFile(paths.colimaYaml, `# ${"x".repeat(1024 * 1024)}\n`);
    expect(await colima.readColimaYaml()).toMatchObject({ ok: false, reason: "too-large" });
    await rm(paths.limaYaml);
    expect(await colima.readLimaYaml()).toMatchObject({ ok: false, reason: "missing" });
    await writeFile(join(home, "planted.yaml"), await fixture("lima.yaml"));
    await symlink(join(home, "planted.yaml"), paths.limaYaml);
    expect(await colima.readLimaYaml()).toMatchObject({ ok: false, reason: "not-a-file" });
    await rm(paths.limaYaml);
    await mkdir(paths.limaYaml);
    expect(await colima.readLimaYaml()).toMatchObject({ ok: false, reason: "not-a-file" });
  });

  it("ps failing is an error for the mux list, and recovery says the mux kill was skipped", async () => {
    await mkdir(join(home, "colima"));
    await fake.write("ps", [{ match: ["pid=,command="], exitCode: 1, stderr: "ps: boom" }]);
    await fake.write("colima", []);
    const colima = createColima(fakeSpawner());
    expect((await colima.muxPids()).ok).toBe(false);
    const recovered = await colima.recover();
    expect(recovered.muxes.ok).toBe(false);
    expect(recovered.stop.ok).toBe(true);
    expect((await fake.calls()).filter((call) => call.bin === "colima").map((call) => call.argv)).toEqual([["stop", "-p", "freevibe", "--force"]]);
  });

  it("limactl list is read with LIMA_HOME under freevibe's home and zod-parsed", async () => {
    const paths = colimaPaths(join(home, "colima"));
    await mkdir(paths.limaHome, { recursive: true });
    await fake.write("limactl", [{ match: ["list"], stdout: `${JSON.stringify(JSON.parse(await fixture("limactl-list.json")))}\n` }]);
    const instance = await createColima(fakeSpawner()).limaInstance();
    expect(instance.ok && overrideHolds(instance.value)).toBe(true);
    const [call] = await fake.calls();
    expect(call?.argv).toEqual(["list", "colima-freevibe", "--json"]);
    expect(call?.env.LIMA_HOME).toBe(paths.limaHome);
  });

  it("lsof's exit 1 with no output is an empty list only for a live pid; a dead pid is an error, never a pass", async () => {
    const live = String(process.pid);
    await fake.write("lsof", [{ match: ["-p", live, "-i"], exitCode: 1 }, { match: ["-p", String(process.ppid)], stdout: "COMMAND PID\nusernet 15377 TCP 127.0.0.1:61868 (LISTEN)\n" }], { match: [], exitCode: 1 });
    const colima = createColima(fakeSpawner());
    expect(await colima.inetSockets(process.pid)).toEqual({ ok: true, value: [] });
    expect(await colima.inetSockets(process.ppid)).toEqual({ ok: true, value: ["usernet 15377 TCP 127.0.0.1:61868 (LISTEN)"] });
    // A pid that does not exist: refused before lsof runs, so its empty answer can never count.
    const calls = (await fake.calls()).length;
    expect((await colima.inetSockets(2_147_483_000)).ok).toBe(false);
    // Pid 0 is freevibe's own process group (kill(0, 0) succeeds): never a pass; nor -1, 1, NaN or a fraction.
    for (const pid of [0, -1, 1, Number.NaN, 1.5]) expect((await colima.inetSockets(pid)).ok).toBe(false);
    expect(await colima.processStartedAt(0)).toBeUndefined();
    expect((await fake.calls()).length).toBe(calls);
  });

  it("a pid that dies while lsof runs is an error, not an empty pass", async () => {
    const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });
    const pid = child.pid ?? 0;
    await fake.write("lsof", [{ match: ["-p", String(pid)], exitCode: 1, delayMs: 600 }]);
    const pending = createColima(fakeSpawner()).inetSockets(pid);
    await new Promise((resolve) => setTimeout(resolve, 150));
    const exited = new Promise((resolve) => child.once("exit", resolve));
    child.kill("SIGKILL");
    await exited;
    expect((await pending).ok).toBe(false);
    expect((await fake.calls()).filter((call) => call.bin === "lsof")).toHaveLength(1);
  });
});

describe.skipIf(isWin)("image (§15.6 Image, the pull window)", () => {
  async function pullSetup(colimaReplies: readonly FakeReply[], dockerReplies: readonly FakeReply[], pullDeadlineMs?: number) {
    await mkdir(join(home, "colima"));
    await fake.write("colima", colimaReplies);
    const dockerFile = await fake.write("docker", dockerReplies);
    // Only the timeout test shortens the pull deadline: a slow start-up of the fake must not fail the others.
    const spawner = fakeSpawner(pullDeadlineMs === undefined ? {} : { shorterDeadlinesMs: { "docker-pull": pullDeadlineMs } });
    return { docker: createDockerCli(spawner, dockerFile, SOCKET), colima: createColima(spawner) };
  }
  const sequence = async (): Promise<string[]> =>
    (await fake.calls()).map((call) => (call.bin === "colima" ? `colima ${call.argv.at(-1) ?? ""}` : `docker ${call.argv[2] ?? ""} ${call.argv[3] ?? ""}`.trim()));

  it("pulls by index digest inside the window, closes it, and checks the .Id", async () => {
    const { docker, colima } = await pullSetup([], [{ match: ["image", "inspect"], stdout: await fixture("image-inspect-pulled.json") }]);
    const result = await pullPinnedImage(docker, colima);
    expect(result).toEqual({ ok: true, value: IMAGE_PIN.indexDigest });
    expect(await sequence()).toEqual([
      "colima /etc/freevibe/fw-pull.nft",
      `docker pull ${PINNED_PULL_REFERENCE}`,
      "colima /etc/freevibe/fw.nft",
      `docker image inspect`,
    ]);
    expect(PINNED_PULL_REFERENCE).toBe(`node:24-bookworm-slim@${IMAGE_PIN.indexDigest}`);
  });

  it("does not pull when the pull rules fail to apply (and re-applies the full rules)", async () => {
    const { docker, colima } = await pullSetup([{ match: ["/etc/freevibe/fw-pull.nft"], exitCode: 1 }], []);
    const result = await pullPinnedImage(docker, colima);
    expect(result.ok ? "" : result.failure.kind).toBe("pull-window-open");
    expect(await sequence()).toEqual(["colima /etc/freevibe/fw-pull.nft", "colima /etc/freevibe/fw.nft"]);
  });

  it("re-applies the full rules when the pull times out", async () => {
    const { docker, colima } = await pullSetup([], [{ match: ["pull"], hang: true }], 1_500);
    const result = await pullPinnedImage(docker, colima);
    expect(result.ok ? undefined : result.failure).toEqual({ kind: "docker", error: { kind: "timeout", deadlineMs: 1_500 } });
    expect(await sequence()).toEqual(["colima /etc/freevibe/fw-pull.nft", `docker pull ${PINNED_PULL_REFERENCE}`, "colima /etc/freevibe/fw.nft"]);
  });

  it("when opening the window fails and the full rules cannot be re-applied either, the result says the window may be open", async () => {
    const { docker, colima } = await pullSetup([{ match: ["ssh"], exitCode: 1 }], []);
    const result = await pullPinnedImage(docker, colima);
    expect(result.ok ? "" : result.failure.kind).toBe("pull-window-close");
    expect((await fake.calls()).some((call) => call.bin === "docker")).toBe(false);
  });

  it("a failed re-apply is the result even when the pull succeeded", async () => {
    const { docker, colima } = await pullSetup([{ match: ["/etc/freevibe/fw.nft"], exitCode: 1 }], []);
    const result = await pullPinnedImage(docker, colima);
    expect(result.ok ? "" : result.failure.kind).toBe("pull-window-close");
  });

  it("a pull that throws still closes the window first; a refused close wins over the throw", async () => {
    const { docker, colima } = await pullSetup([], []);
    const throwing = { ...docker, pull: async () => Promise.reject(new Error("pull blew up")) };
    await expect(() => pullPinnedImage(throwing, colima)).rejects.toThrow(/pull blew up/);
    expect(await sequence()).toEqual(["colima /etc/freevibe/fw-pull.nft", "colima /etc/freevibe/fw.nft"]);
    // The COLIMA_HOME guard refuses the close (home swapped for a symlink mid-pull): a result, never a bare throw.
    const swapped: Colima = { ...colima, setFirewall: async (mode) => (mode === "full" ? Promise.reject(new Error("COLIMA_HOME is a symlink")) : colima.setFirewall(mode)) };
    const refused = await pullPinnedImage(docker, swapped);
    expect(refused.ok ? undefined : refused.failure).toEqual({ kind: "pull-window-close", error: { kind: "refused", detail: "COLIMA_HOME is a symlink" } });
    expect(await pullPinnedImage(throwing, swapped)).toMatchObject({ ok: false, failure: { kind: "pull-window-close" } });
    // Opening refused and closing refused: still a result that says the window may be open.
    const bothRefused: Colima = { ...colima, setFirewall: async () => Promise.reject(new Error("refused")) };
    expect(await pullPinnedImage(docker, bothRefused)).toMatchObject({ ok: false, failure: { kind: "pull-window-close", error: { kind: "refused" } } });
  });

  it("classic image store: the index digest is unknown, the config digest answers, and that ID is accepted", async () => {
    const loaded = JSON.parse(await fixture("image-inspect-loaded.json")) as { Id: string }[];
    const { docker } = await dockerWith([
      { match: ["inspect", IMAGE_PIN.indexDigest], exitCode: 1, stderr: "Error response from daemon: No such image" },
      { match: ["inspect", IMAGE_PIN.arm64ConfigDigest], stdout: JSON.stringify([{ ...loaded[0], Id: IMAGE_PIN.arm64ConfigDigest }]) },
    ]);
    expect(await checkPinnedImage(docker)).toEqual({ ok: true, value: IMAGE_PIN.arm64ConfigDigest });
    expect((await fake.calls()).map((call) => call.argv.slice(2))).toEqual([
      ["image", "inspect", IMAGE_PIN.indexDigest],
      ["image", "inspect", IMAGE_PIN.arm64ConfigDigest],
    ]);
  });

  it("classic image store: the tarball is saved by the config digest the check found", async () => {
    const loaded = JSON.parse(await fixture("image-inspect-loaded.json")) as { Id: string }[];
    const { docker: real } = await dockerWith([
      { match: ["inspect", IMAGE_PIN.indexDigest], exitCode: 1, stderr: "No such image" },
      { match: ["inspect", IMAGE_PIN.arm64ConfigDigest], stdout: JSON.stringify([{ ...loaded[0], Id: IMAGE_PIN.arm64ConfigDigest }]) },
    ]);
    const docker = { ...real, save: async (reference: string, outPath: string) => (await writeFile(outPath, "tar-bytes"), real.save(reference, outPath)) };
    expect((await saveTarball(docker, join(home, "sandboxes", "image"))).ok).toBe(true);
    const save = (await fake.calls()).find((call) => call.argv[2] === "save");
    expect(save?.argv.at(-1)).toBe(IMAGE_PIN.arm64ConfigDigest);
  });

  it("the lookup stops at an engine fault and fails when no accepted ID answers", async () => {
    const { docker } = await dockerWith([{ match: ["inspect", IMAGE_PIN.indexDigest], hang: true }], { shorterDeadlinesMs: { docker: 1_500 } });
    expect(await checkPinnedImage(docker)).toEqual({ ok: false, failure: { kind: "docker", error: { kind: "timeout", deadlineMs: 1_500 } } });
    expect(await fake.calls()).toHaveLength(1);
    const missing = await dockerWith([{ match: ["inspect"], exitCode: 1, stderr: "No such image" }]);
    expect(await checkPinnedImage(missing.docker)).toMatchObject({ ok: false, failure: { kind: "docker", error: { kind: "exit", code: 1 } } });
  });

  it("an image whose .Id is not accepted fails as image-mismatch", async () => {
    const wrong = JSON.parse(await fixture("image-inspect-loaded.json")) as { Id: string }[];
    const { docker } = await dockerWith([{ match: ["image", "inspect"], stdout: JSON.stringify([{ ...wrong[0], Id: `sha256:${"a".repeat(64)}` }]) }]);
    expect(await checkPinnedImage(docker)).toEqual({ ok: false, failure: { kind: "image-mismatch", id: `sha256:${"a".repeat(64)}` } });
  });

  it("the tarball is named by its own sha256, re-checked before docker load", async () => {
    const imageDir = join(home, "sandboxes", "image");
    await mkdir(imageDir, { recursive: true });
    // The fake docker writes the tar where `save -o` says; its bytes are fixed.
    const dockerFile = await fake.write("docker", [{ match: ["image", "inspect"], stdout: await fixture("image-inspect-loaded.json") }]);
    const spawner = fakeSpawner();
    const real = createDockerCli(spawner, dockerFile, SOCKET);
    const docker = { ...real, save: async (reference: string, outPath: string) => (await writeFile(outPath, "tar-bytes"), real.save(reference, outPath)) };
    const saved = await saveTarball(docker, imageDir);
    const sha = createHash("sha256").update("tar-bytes").digest("hex");
    // Saved by the ID the check found (here the containerd store's index digest).
    expect((await fake.calls()).map((call) => call.argv[2])).toEqual(["image", "save"]);
    expect((await fake.calls())[1]?.argv.at(-1)).toBe(IMAGE_PIN.indexDigest);
    expect(saved).toEqual({ ok: true, value: join(imageDir, `${sha}.tar`) });
    expect((await stat(join(imageDir, `${sha}.tar`))).mode & 0o777).toBe(0o600);
    expect(await fileSha256(join(imageDir, `${sha}.tar`))).toBe(sha);
    expect(await loadTarball(real, join(imageDir, `${sha}.tar`))).toEqual({ ok: true, value: IMAGE_PIN.indexDigest });
    await writeFile(join(imageDir, `${sha}.tar`), "tampered");
    const before = (await fake.calls()).length;
    expect(await loadTarball(real, join(imageDir, `${sha}.tar`))).toEqual({ ok: false, failure: { kind: "tarball-changed" } });
    expect(await loadTarball(real, join(imageDir, "pending.tar"))).toEqual({ ok: false, failure: { kind: "tarball-name" } });
    expect((await fake.calls()).length).toBe(before);
  });

  it("TREE_CMD is exactly the S17 listing behind the pinned tree hash", () => {
    // sha256 of TREE_CMD as bash expands it in scripts/sandbox/s17-probe.sh (S17 rounds 1–3).
    expect(createHash("sha256").update(TREE_CMD).digest("hex")).toBe("883b44bb7bf7024b80b4eb1c53baa759f0800b553445d52be3e57bd2f4112b83");
    const script = fileURLToPath(new URL("../scripts/sandbox/s17-probe.sh", import.meta.url));
    const expanded = execFileSync("/bin/bash", ["-c", `eval "$(sed -n '/^TREE_PRUNE=/,/| sort"$/p' "$1")"; printf '%s' "$TREE_CMD"`, "bash", script], { encoding: "utf8" });
    expect(TREE_CMD).toBe(expanded);
    expect(treeHashMatches(IMAGE_PIN.rootfsTreeSha256)).toBe(true);
    expect(treeHashMatches("0".repeat(64))).toBe(false);
  });
});

it("online rules let containers reach the internet without the invalid overlapping CIDR", async () => {
  // The private-range set once repeated 192.168.0.0/24 inside 192.168.0.0/16, which `nft` rejects
  // ("conflicting intervals"), so no pull or online rule file ever loaded.
  const { FW_ONLINE_RULES, FW_PULL_RULES } = await import("../src/agent/sandbox/engine/colima.js");
  for (const rules of [FW_PULL_RULES, FW_ONLINE_RULES]) {
    expect(rules).not.toContain("192.168.0.0/24");
    expect(rules).toContain("192.168.0.0/16");
  }
  // Containers leave through FORWARD, which used to drop everything.
  const forward = /chain forward \{[\s\S]*?\n {2}\}/u.exec(FW_ONLINE_RULES)?.[0] ?? "";
  expect(forward).toContain("ct state established,related accept");
  expect(forward).toContain("tcp dport 443 accept");
  expect(forward).toContain("ip daddr @nonpublic4 drop");
});
