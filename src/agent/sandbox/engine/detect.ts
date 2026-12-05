/**
 * src/agent/sandbox/engine/detect.ts — which engine a sandbox uses (spec §15.2 "Detection order",
 * §15.6 "Sockets", §15.17, Invariant 8).
 *
 * - **x64 stops first** with `unsupported-arch`, nothing spawned: the image pin and rootfs hash exist
 *   for linux/arm64 only (§15.6), so every tier would fail P4.
 * - **macOS**, first healthy candidate wins: (1) freevibe's own Colima profile (started on demand when
 *   it exists but is down); (2) an engine already running behind a known local socket (Colima default,
 *   Docker Desktop, OrbStack, Rancher), tier `container-shared-vm`; (3) an installed engine that is
 *   stopped → `engine-stopped` (card C7 asks; freevibe never starts or stops it unasked); (4) nothing →
 *   `no-engine`.
 * - **Linux** (Docker Engine, `container-host-kernel`) and **Windows** (Docker Desktop) have one
 *   candidate each, are «sin verificar», and never exceed grade `attended`.
 * - Unix socket paths are POSIX paths on every host (win32 uses the named pipe only).
 * - On Linux the endpoint records whether the engine is rootless (`docker info` SecurityOptions).
 * - Only `docker info` is spawned, and only against sockets that exist. The candidates list says why
 *   each one was skipped, for `/estado`.
 */
import { lstat } from "node:fs/promises";
import path, { posix } from "node:path";
import type { Localized } from "../../../catalog/schema.js";
import { UNATTENDED_GATE_PASSED } from "../gate.js";
import type { HostSpawner } from "../host-spawn.js";
import type { EngineEndpoint, EngineKind, HostArch, HostPlatform, IsolationTier, SandboxExitCode, SandboxFailure, SandboxGrade } from "../types.js";
import { colimaPaths } from "./colima.js";
import { createDockerCli, localEngineSocket, type SocketContext } from "./docker-cli.js";
import { isRootless } from "./inspect-schema.js";

/** §15.12.1 `tier.unverified`, appended on linux and win32. */
export const UNVERIFIED_LABEL: Localized = Object.freeze({ es: "sin verificar en este sistema", en: "not verified on this system" });

export type CandidateStatus = "running" | "stopped" | "not-found" | "no-answer" | "refused";

export interface EngineCandidate {
  readonly kind: EngineKind;
  readonly tier: IsolationTier;
  readonly status: CandidateStatus;
}

export interface DetectedEngine {
  readonly kind: EngineKind;
  readonly tier: IsolationTier;
  /** The highest grade a probe may mint on this engine (§15.7); the probe can only lower it. */
  readonly gradeCeiling: SandboxGrade;
  /** False on linux and win32: every label carries `UNVERIFIED_LABEL`. */
  readonly verified: boolean;
  readonly labels: readonly Localized[];
  /** Present when the engine answered `docker info`. */
  readonly endpoint?: EngineEndpoint;
  /** freevibe's profile exists but its VM is down: start it (engine/colima.ts), then detect again. */
  readonly needsStart: boolean;
}

export type Detection =
  | { readonly ok: true; readonly engine: DetectedEngine; readonly candidates: readonly EngineCandidate[] }
  | { readonly ok: false; readonly failure: SandboxFailure; readonly candidates: readonly EngineCandidate[] };

export interface DetectDeps {
  readonly platform: NodeJS.Platform;
  readonly arch: string;
  readonly spawner: HostSpawner;
  /** The real home folder. */
  readonly home: string;
  readonly freevibeHome: string;
  readonly xdgRuntimeDir?: string;
  /** Tests inject these; the defaults use lstat. */
  readonly isSocket?: (file: string) => Promise<boolean>;
  readonly exists?: (file: string) => Promise<boolean>;
}

interface SocketSpec {
  readonly kind: EngineKind;
  readonly file: string;
}

const lstatIs = (test: (stat: Awaited<ReturnType<typeof lstat>>) => boolean) => async (file: string): Promise<boolean> => {
  try {
    return test(await lstat(file));
  } catch {
    return false;
  }
};

function hostPlatform(platform: NodeJS.Platform): HostPlatform | undefined {
  return platform === "darwin" || platform === "linux" || platform === "win32" ? platform : undefined;
}

function hostArch(arch: string): HostArch | undefined {
  return arch === "arm64" || arch === "x64" ? arch : undefined;
}

/** Grade `auto` only for freevibe's VM on darwin arm64 with the S17 gate passed (§15.7). */
export function gradeCeilingFor(tier: IsolationTier, platform: HostPlatform, arch: HostArch, gatePassed: boolean = UNATTENDED_GATE_PASSED): SandboxGrade {
  return tier === "vm-dedicated" && platform === "darwin" && arch === "arm64" && gatePassed ? "auto" : "attended";
}

/** Why unattended work is refused on this engine, or undefined when it may run (`/encargar`, `-p --sandbox`). */
export function unattendedRefusal(engine: DetectedEngine, platform: NodeJS.Platform, gatePassed: boolean = UNATTENDED_GATE_PASSED): SandboxFailure | undefined {
  if (platform !== "darwin") return { kind: "unattended-unavailable", why: "platform" };
  if (engine.tier !== "vm-dedicated") return { kind: "unattended-unavailable", why: "tier" };
  if (!gatePassed || engine.gradeCeiling !== "auto") return { kind: "unattended-unavailable", why: "gate-closed" };
  return undefined;
}

/** Exit code of a headless sandbox command refused before it started (§15.11). */
export function preStartExitCode(failure: SandboxFailure): SandboxExitCode {
  switch (failure.kind) {
    case "folder":
    case "busy":
    case "vm-busy":
      return 2;
    default:
      return 5;
  }
}

function runningSockets(deps: DetectDeps, platform: HostPlatform): readonly SocketSpec[] {
  if (platform === "linux") {
    const xdg = deps.xdgRuntimeDir !== undefined && posix.isAbsolute(deps.xdgRuntimeDir) ? [{ kind: "docker-engine" as const, file: posix.join(deps.xdgRuntimeDir, "docker.sock") }] : [];
    return [{ kind: "docker-engine", file: "/var/run/docker.sock" }, ...xdg];
  }
  return [
    { kind: "colima-other", file: posix.join(deps.home, ".colima", "default", "docker.sock") },
    { kind: "docker-desktop", file: posix.join(deps.home, ".docker", "run", "docker.sock") },
    { kind: "orbstack", file: posix.join(deps.home, ".orbstack", "run", "docker.sock") },
    { kind: "rancher-desktop", file: posix.join(deps.home, ".rd", "docker.sock") },
    { kind: "docker-desktop", file: "/var/run/docker.sock" },
  ];
}

/** Apps whose presence means "installed but stopped" (step 3). */
function installedApps(deps: DetectDeps): readonly SocketSpec[] {
  return [
    { kind: "colima-other", file: posix.join(deps.home, ".colima", "default") },
    { kind: "docker-desktop", file: "/Applications/Docker.app" },
    { kind: "orbstack", file: "/Applications/OrbStack.app" },
    { kind: "rancher-desktop", file: "/Applications/Rancher Desktop.app" },
  ];
}

function tierOf(kind: EngineKind, platform: HostPlatform): IsolationTier {
  if (kind === "colima-freevibe") return "vm-dedicated";
  return platform === "linux" ? "container-host-kernel" : "container-shared-vm";
}

interface Probed {
  readonly candidate: EngineCandidate;
  readonly endpoint?: EngineEndpoint;
}

/** `docker info` against one socket. Only sockets that exist and are on the §15.6 list are tried. */
async function tryEngine(deps: DetectDeps, platform: HostPlatform, spec: SocketSpec, socketUri: string): Promise<Probed> {
  const tier = tierOf(spec.kind, platform);
  const context: SocketContext = { home: deps.home, freevibeHome: deps.freevibeHome, xdgRuntimeDir: deps.xdgRuntimeDir };
  const local = localEngineSocket(socketUri, context);
  if (!local.ok) return { candidate: { kind: spec.kind, tier, status: "refused" } };
  const dockerBin = deps.spawner.resolve("docker");
  if (dockerBin === undefined) return { candidate: { kind: spec.kind, tier, status: "not-found" } };
  const info = await createDockerCli(deps.spawner, dockerBin, local.socket).info();
  if (!info.ok) return { candidate: { kind: spec.kind, tier, status: "no-answer" } };
  const colimaBin = spec.kind.startsWith("colima") ? deps.spawner.resolve("colima") : undefined;
  const rootless = platform === "linux" ? { rootless: isRootless(info.value) } : {};
  const endpoint: EngineEndpoint = { kind: spec.kind, dockerBin, ...(colimaBin === undefined ? {} : { colimaBin }), socket: local.socket, engineId: info.value.ID, ...rootless };
  return { candidate: { kind: spec.kind, tier, status: "running" }, endpoint: Object.freeze(endpoint) };
}

function detected(kind: EngineKind, platform: HostPlatform, arch: HostArch, endpoint: EngineEndpoint | undefined): DetectedEngine {
  const tier = tierOf(kind, platform);
  const verified = platform === "darwin";
  const labels = verified ? [] : [UNVERIFIED_LABEL];
  return Object.freeze({ kind, tier, gradeCeiling: gradeCeilingFor(tier, platform, arch), verified, labels, ...(endpoint ? { endpoint } : {}), needsStart: endpoint === undefined });
}

async function freevibeProfile(deps: DetectDeps, isSocket: (file: string) => Promise<boolean>, exists: (file: string) => Promise<boolean>): Promise<Probed | "absent"> {
  const paths = colimaPaths(path.join(deps.freevibeHome, "colima"));
  if (!(await exists(paths.colimaYaml)) && !(await exists(paths.limaDir))) return "absent";
  if (!(await isSocket(paths.socket))) return { candidate: { kind: "colima-freevibe", tier: "vm-dedicated", status: "stopped" } };
  return tryEngine(deps, "darwin", { kind: "colima-freevibe", file: paths.socket }, `unix://${paths.socket}`);
}

async function firstRunning(deps: DetectDeps, platform: HostPlatform, isSocket: (file: string) => Promise<boolean>): Promise<readonly Probed[]> {
  const specs = platform === "win32" ? [] : runningSockets(deps, platform);
  const found: Probed[] = [];
  for (const spec of specs) {
    if (!(await isSocket(spec.file))) continue;
    const probed = await tryEngine(deps, platform, spec, `unix://${spec.file}`);
    found.push(probed);
    if (probed.endpoint) break;
  }
  if (platform === "win32") found.push(await tryEngine(deps, platform, { kind: "docker-desktop", file: "" }, "npipe:////./pipe/docker_engine"));
  return found;
}

/** Runs the detection order for this machine. Never starts or stops anything. */
export async function detectEngine(deps: DetectDeps): Promise<Detection> {
  const platform = hostPlatform(deps.platform);
  const arch = hostArch(deps.arch);
  if (platform === undefined) return { ok: false, failure: { kind: "no-engine" }, candidates: [] };
  if (arch !== "arm64") return { ok: false, failure: { kind: "unsupported-arch", arch: arch ?? "x64" }, candidates: [] };
  const isSocket = deps.isSocket ?? lstatIs((stat) => stat.isSocket());
  const exists = deps.exists ?? lstatIs(() => true);
  const own = platform === "darwin" ? await freevibeProfile(deps, isSocket, exists) : "absent";
  if (own !== "absent" && own.endpoint) return { ok: true, engine: detected("colima-freevibe", platform, arch, own.endpoint), candidates: [own.candidate] };
  const ownCandidates = own === "absent" ? [] : [own.candidate];
  if (own !== "absent" && own.candidate.status === "stopped") {
    return { ok: true, engine: detected("colima-freevibe", platform, arch, undefined), candidates: ownCandidates };
  }
  const running = await firstRunning(deps, platform, isSocket);
  const candidates = [...ownCandidates, ...running.map((probed) => probed.candidate)];
  const winner = running.find((probed) => probed.endpoint !== undefined);
  if (winner?.endpoint) return { ok: true, engine: detected(winner.endpoint.kind, platform, arch, winner.endpoint), candidates };
  if (platform === "darwin") {
    for (const app of installedApps(deps)) {
      if (await exists(app.file)) return { ok: false, failure: { kind: "engine-stopped", engine: app.kind }, candidates: [...candidates, { kind: app.kind, tier: tierOf(app.kind, platform), status: "stopped" }] };
    }
  }
  return { ok: false, failure: { kind: "no-engine" }, candidates };
}
