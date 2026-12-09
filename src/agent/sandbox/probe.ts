import { createHash, randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, mkdtemp, open, realpath, rm, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { freevibeHome, freevibeWorkRoot } from "../../lib/paths.js";
import { containerArguments, verifyContainer } from "./container-args.js";
import { createColima, type Colima } from "./engine/colima.js";
import { detectEngine } from "./engine/detect.js";
import { createDockerCli, type DockerCli } from "./engine/docker-cli.js";
import { checkPinnedImage, TREE_CMD, treeHashMatches } from "./engine/image.js";
import { engineMeetsMinimums, type ImageInspect } from "./engine/inspect-schema.js";
import { UNATTENDED_GATE_PASSED } from "./gate.js";
import { createHostSpawner } from "./host-spawn.js";
import { createMintRegistry } from "./minted.js";
import {
  CGROUP_CHECK, checkNetworkClosed, containerMountsMatch, dedicatedShareMatches, firewallMatches, forwardingDisabled, FS_CHECK, IDENTITY_CHECK, isTcpPort, vmConnectTargets,
} from "./probe-checks.js";
import type { LostReason, ProbeItemId, ProbeItemResult, ProbeReport, SandboxLease, VmIdentity } from "./types.js";

const leases = createMintRegistry<SandboxLease>();
export const isMintedLease = leases.isMinted;

interface Control {
  readonly docker: DockerCli;
  readonly colima?: Colima;
  readonly image: ImageInspect;
  lose(reason: LostReason): void;
}

const controlByLease = new WeakMap<SandboxLease, Control>();

export function controlForLease(lease: SandboxLease): Control | undefined {
  return isMintedLease(lease) ? controlByLease.get(lease) : undefined;
}

export interface SandboxProbeOptions {
  readonly projectRoot: string;
  readonly gatewayPort: number;
  /** SC-15: more host ports the sandbox must not reach (the web app's port). A bad port fails P7. */
  readonly extraClosedPorts?: readonly number[];
  readonly expectedEngineId?: string;
  readonly signal?: AbortSignal;
}

interface ProbeRunner {
  readonly id: string;
  readonly work: string;
  readonly nonce: string;
  run(command: string, opts?: { readonly canary?: boolean }): Promise<string | undefined>;
  verifiesKill(): Promise<boolean>;
}

function probeRunner(docker: DockerCli, image: ImageInspect, workspace: string, runDir: string, nonce: string, signal: AbortSignal): ProbeRunner {
  const id = `probe-${randomBytes(8).toString("hex")}`;
  let counter = 0;
  const inContainer = async <T>(command: string, check: (name: string) => Promise<T>, canary?: boolean): Promise<T | undefined> => {
    if (signal.aborted) return undefined;
    const name = `fv-${id}-${++counter}`;
    const args = containerArguments({ id, name, imageId: image.Id, workspace, runDir, relativeCwd: "", command, timeoutMs: 30_000 });
    const created = await docker.run(args.argv, { signal, ...(canary ? { canary: { [`FV_CANARY_${id.slice(6)}`]: "probe" } } : {}) });
    let result: T | undefined;
    if (created.ok) {
      const verified = await docker.inspectContainer(name);
      if (!signal.aborted && verified.ok && verifyContainer(verified.value, image, args)) result = await check(name);
    }
    const removed = await docker.run(["rm", "-f", name]);
    return removed.ok && !signal.aborted ? result : undefined;
  };
  return {
    id,
    work: workspace,
    nonce,
    run: (command, opts = {}) => inContainer(command, async (name) => {
      const result = await docker.attach(name, { signal });
      return result.ok ? result.value : undefined;
    }, opts.canary),
    async verifiesKill() {
      const stopped = await inContainer("sleep 30", async (name) => {
        const started = await docker.run(["start", name], { signal });
        if (!started.ok) return false;
        const before = Date.now();
        const killed = await docker.run(["kill", name], { signal });
        if (!killed.ok || Date.now() - before > 2_000) return false;
        const state = await docker.inspectContainer(name);
        return state.ok && !state.value.State.Running && state.value.State.Status === "exited";
      });
      const remaining = await docker.psByLabel(`freevibe.sandbox=${id}`);
      return stopped === true && remaining.ok && remaining.value.length === 0;
    },
  };
}

async function checkVmConnects(colima: Colima, port: number, extraClosedPorts: readonly number[]): Promise<boolean> {
  const targets = vmConnectTargets(port, extraClosedPorts);
  const check = 'timeout 3 bash -c "</dev/tcp/$1" 2>/dev/null; status=$?; test "$status" = 1 || test "$status" = 124';
  const results = await Promise.all(targets.map((target) => colima.ssh(["bash", "-c", check, "freevibe-probe", target])));
  return results.every((result) => result.ok);
}

async function checkCanary(runner: ProbeRunner, colima?: Colima): Promise<boolean> {
  const name = `sandbox-canary-${randomBytes(8).toString("hex")}`;
  const file = join(freevibeHome(), name);
  await writeFile(file, "freevibe sandbox probe\n", { mode: 0o600, flag: "wx" });
  try {
    const inner = await runner.run(`find / \\( -path /proc -o -path /sys \\) -prune -o -name ${name} -print 2>/dev/null; echo END`);
    if (inner?.trim() !== "END") return false;
    const guest = colima && await colima.ssh(["sudo", "find", "/", "(", "-path", "/proc", "-o", "-path", "/sys", ")", "-prune", "-o", "-name", name, "-print"], { search: true });
    return !colima || (guest?.ok === true && guest.value.trim() === "");
  } finally {
    await unlink(file);
  }
}

async function checkRoundTrip(runner: ProbeRunner): Promise<boolean> {
  const hello = randomBytes(16).toString("hex");
  await writeFile(join(runner.work, "hello"), hello, { mode: 0o600, flag: "wx" });
  const shown = await runner.run('cat /work/hello && printf "%s:%s" "$(cat /work/hello)" "$(cat /run/fv/nonce)" >/work/back');
  if (shown !== hello) return false;
  const file = join(runner.work, "back");
  const prior = await lstat(file);
  if (!prior.isFile() || prior.nlink !== 1 || prior.uid !== process.getuid?.() || prior.size !== hello.length + 1 + runner.nonce.length) return false;
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const current = await handle.stat();
    if (current.ino !== prior.ino || current.dev !== prior.dev || current.nlink !== 1 || current.size !== prior.size) return false;
    return await handle.readFile("utf8") === `${hello}:${runner.nonce}`;
  } finally {
    await handle.close();
  }
}

function hostPlatform(platform: NodeJS.Platform): platform is "darwin" | "linux" | "win32" {
  return platform === "darwin" || platform === "linux" || platform === "win32";
}

export async function probeSandbox(options: SandboxProbeOptions): Promise<ProbeReport> {
  const items: ProbeItemResult[] = [];
  if (!hostPlatform(process.platform)) return { ok: false, items, failure: { kind: "no-engine" } };
  if (process.arch !== "arm64") return { ok: false, items, failure: { kind: "unsupported-arch", arch: "x64" } };
  const extraClosedPorts = options.extraClosedPorts ?? [];
  if (![options.gatewayPort, ...extraClosedPorts].every(isTcpPort)) {
    return { ok: false, items, failure: { kind: "probe", item: "P7" } };
  }
  const workRoot = freevibeWorkRoot();
  const spawner = createHostSpawner({ projectRoots: [options.projectRoot] });
  const detection = await detectEngine({ spawner, platform: process.platform, arch: process.arch, home: homedir(), freevibeHome: freevibeHome() });
  if (!detection.ok) return { ok: false, items, failure: detection.failure };
  const { engine } = detection;
  const endpoint = engine.endpoint;
  if (!endpoint) return { ok: false, items, failure: { kind: "engine-stopped", engine: engine.kind } };
  const docker = createDockerCli(spawner, endpoint.dockerBin, endpoint.socket);
  const colima = engine.tier === "vm-dedicated" ? createColima(spawner) : undefined;
  const signal = AbortSignal.any([AbortSignal.timeout(30_000), ...(options.signal ? [options.signal] : [])]);
  const checked = async (id: ProbeItemId, check: () => boolean | Promise<boolean>): Promise<void> => {
    const started = Date.now();
    let ok: boolean;
    try {
      ok = !signal.aborted && await check() && !signal.aborted;
    } catch {
      ok = false;
    }
    items.push({ id, ok, ms: Date.now() - started });
    if (!ok) throw new Error(id);
  };
  let dir: string | undefined;
  let image: ImageInspect | undefined;
  let vm: VmIdentity | undefined;
  try {
    await checked("P1", async () => {
      const info = await docker.info({ signal });
      if (!info.ok || info.value.ID !== endpoint.engineId || !engineMeetsMinimums(info.value)) return false;
      if (options.expectedEngineId !== undefined && options.expectedEngineId !== info.value.ID) return false;
      if (colima) vm = await colima.readVmIdentity();
      return !colima || vm !== undefined;
    });
    if (colima) await checked("P2", async () => {
      const [lima, vmConfig, mounts] = await Promise.all([
        colima.readLimaYaml(), colima.readColimaYaml(), colima.ssh(["cat", "/proc/mounts"]),
      ]);
      return lima.ok && vmConfig.ok && mounts.ok && dedicatedShareMatches(workRoot, vmConfig.value, lima.value, mounts.value);
    });
    const pinned = await checkPinnedImage(docker);
    if (!pinned.ok) return { ok: false, items, failure: { kind: pinned.failure.kind === "docker" && pinned.failure.error.kind === "exit" ? "image-missing" : "image-mismatch" } };
    const inspected = await docker.inspectImage(pinned.value);
    if (!inspected.ok || inspected.value.Os !== "linux" || inspected.value.Architecture !== "arm64") {
      return { ok: false, items, failure: { kind: "image-mismatch" } };
    }
    image = inspected.value;
    await mkdir(workRoot, { recursive: true, mode: 0o700 });
    const rootStat = await lstat(workRoot);
    if (await realpath(workRoot) !== workRoot || !rootStat.isDirectory() || rootStat.uid !== process.getuid?.() || (rootStat.mode & 0o077) !== 0) {
      return { ok: false, items, failure: { kind: "folder", reason: "inside-work-root" } };
    }
    dir = await mkdtemp(join(workRoot, "probe-"));
    const work = join(dir, "work");
    const run = join(dir, "run");
    const nonce = randomBytes(16).toString("hex");
    await mkdir(work, { mode: 0o700 });
    await mkdir(run, { mode: 0o700 });
    await writeFile(join(run, "nonce"), nonce, { mode: 0o400 });
    const runner = probeRunner(docker, image, work, run, nonce, signal);
    await checked("P3", async () => {
      const bootId = await runner.run("cat /proc/sys/kernel/random/boot_id");
      return bootId !== undefined && (!vm || bootId.trim() === vm.bootId);
    });
    await checked("P4", async () => {
      const listing = await runner.run(TREE_CMD);
      return listing !== undefined && treeHashMatches(createHash("sha256").update(listing).digest("hex"));
    });
    await checked("P5", async () => (await runner.run(IDENTITY_CHECK))?.trim().replace(/\s+/g, " ") === "1000 CapEff: 0000000000000000 NoNewPrivs: 1 Seccomp: 2");
    await checked("P6", async () => containerMountsMatch(await runner.run(FS_CHECK) ?? "", Boolean(colima)));
    await checked("P7", () => checkNetworkClosed((command) => runner.run(command), options.gatewayPort, extraClosedPorts));
    await checked("P8", async () => {
      const output = await runner.run("tr '\\0' '\\n' </proc/1/environ | cut -d= -f1 | sort", { canary: true });
      const keys = ["FORCE_COLOR", "FREEVIBE_AGENT", "FREEVIBE_CMD", "GIT_PAGER", "GIT_TERMINAL_PROMPT", "HOME", "HOSTNAME", "NODE_VERSION", "NO_COLOR", "PAGER", "PATH", "YARN_VERSION", "npm_config_cache"];
      return output?.trim().split("\n").sort().join("\n") === keys.sort().join("\n");
    });
    await checked("P9", async () => (await runner.run(CGROUP_CHECK))?.trim() === "256\n2147483648\n200000 100000");
    await checked("P10", () => checkCanary(runner, colima));
    await checked("P11", () => runner.verifiesKill());
    await checked("P12", () => checkRoundTrip(runner));
    if (colima) {
      await checked("P13", async () => {
        const firewall = await colima.ssh(["sudo", "nft", "list", "table", "inet", "freevibe"]);
        return firewall.ok && firewallMatches(firewall.value) && await checkVmConnects(colima, options.gatewayPort, extraClosedPorts);
      });
      await checked("P14", async () => vm !== undefined && await forwardingDisabled(colima, vm.hostagentPid));
    }
  } catch {
    const item = items.find(({ ok }) => !ok)?.id ?? "P1";
    return { ok: false, items, failure: { kind: "probe", item } };
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true });
  }
  if (!image || signal.aborted) return { ok: false, items, failure: { kind: "probe", item: "P1" } };
  let lost: LostReason | undefined;
  const proof = {
    platform: process.platform,
    arch: process.arch,
    engineId: endpoint.engineId,
    imageId: image.Id,
    probedAt: Date.now(),
    status: () => lost ? "lost" : "active",
    lostReason: () => lost,
    tier: engine.tier,
    grade: colima && vm && UNATTENDED_GATE_PASSED ? engine.gradeCeiling : "attended",
    vm,
  };
  const lease = leases.mint(proof as unknown as SandboxLease);
  controlByLease.set(lease, { docker, colima, image, lose: (reason) => { lost ??= reason; } });
  return { ok: true, items, lease };
}
