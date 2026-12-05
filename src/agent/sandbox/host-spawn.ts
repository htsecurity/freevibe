/**
 * src/agent/sandbox/host-spawn.ts — the only sandbox-side process starter (spec §15.3, §15.6, A15.1).
 *
 * Together with src/agent/exec/run.ts this is the only file under src/agent/** and src/app/** that
 * imports node:child_process (arch rule e). Every sandbox and unattended module starts programs here:
 *
 * - **Allowlist.** Only the binaries of the §15.3 table (`SpawnBinary`), each resolved once to an
 *   absolute path in fixed folders, never through PATH. The realpath must be a regular executable
 *   file outside freevibeWorkRoot(), freevibe's sandboxes folder and any project root the caller names.
 * - **Runtime checks, before spawning.** The file must be the resolved path of the binary its call kind
 *   belongs to, and the cwd must be exactly `/`, so nothing a copy plants is picked up from the cwd.
 * - **Env from scratch (§15.6).** `{PATH: fixed, HOME: <real home>, DOCKER_CONFIG: <sandboxes>/docker-config}`,
 *   plus `COLIMA_HOME` for colima and `LIMA_HOME` for limactl (and `SystemRoot` on win32). process.env is never read for the child, so no
 *   provider key, DOCKER_HOST or DOCKER_CONTEXT reaches it. The only extra key ever allowed is P8's
 *   `FV_CANARY_<rand>` on a docker call.
 * - **Own Colima home guard (A15.1 A-HOME).** colima and limactl are refused unless
 *   `~/.freevibe/colima` (and, for limactl, its `_lima`) exists and is a real folder, not a symlink:
 *   Colima silently falls back to `~/.colima` when its home is missing.
 * - **Hard deadlines (A-TIMEOUT).** Every call runs in its own process group (POSIX) under the deadline
 *   of its kind; at the deadline the whole group gets SIGKILL and the call returns `timeout` at once,
 *   without waiting for pipes a survivor may still hold. Callers treat a timeout as a docker error.
 *   A program that exits before its deadline is an `exit`, even while a survivor still holds its pipes.
 * - **Test seams stay out of production.** Fake binary folders and shorter deadlines exist only through
 *   `createHostSpawnerForTests`; `createHostSpawner` takes the project roots and nothing that moves
 *   resolution or deadlines.
 *
 * shell is always false and argv is always an array. Windows is unverified (§15.17): there the child
 * is killed alone, as Node cannot signal a process group.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { accessSync, constants, lstatSync, realpathSync, statSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import path from "node:path";
import { freevibeHome, freevibePaths, freevibeWorkRoot } from "../../lib/paths.js";
import { COLIMA_HOME_SUBPATH } from "./gate.js";
import type { HostBinary } from "./types.js";

/**
 * The §15.3 binaries. `limactl` and `lsof` were added to the table in S17 round 2 (P14) but are
 * missing from the frozen `HostBinary` contract, so this module widens it locally.
 */
export type SpawnBinary = HostBinary | "limactl" | "lsof";

export const SPAWN_BINARIES: readonly SpawnBinary[] = Object.freeze([
  "docker",
  "colima",
  "limactl",
  "lsof",
  "cp",
  "ps",
  "caffeinate",
  "osascript",
  "tmutil",
  "brew",
] as const);

const BREW_FOLDERS = Object.freeze(["/opt/homebrew/bin", "/usr/local/bin"] as const);
const DOCKER_POSIX_FOLDERS = Object.freeze([
  "/opt/homebrew/bin",
  "/usr/local/bin",
  "/usr/bin",
  "/Applications/Docker.app/Contents/Resources/bin",
] as const);

/** Fixed folders per binary on macOS and Linux (§15.3 table; docker per §15.6). */
export const POSIX_BINARY_FOLDERS: Readonly<Record<SpawnBinary, readonly string[]>> = Object.freeze({
  docker: DOCKER_POSIX_FOLDERS,
  colima: BREW_FOLDERS,
  limactl: BREW_FOLDERS,
  lsof: Object.freeze(["/usr/sbin"]),
  cp: Object.freeze(["/bin"]),
  ps: Object.freeze(["/bin"]),
  caffeinate: Object.freeze(["/usr/bin"]),
  osascript: Object.freeze(["/usr/bin"]),
  tmutil: Object.freeze(["/usr/bin"]),
  brew: BREW_FOLDERS,
});

/** The PATH every child gets on macOS and Linux: fixed, never inherited. */
export const POSIX_FIXED_PATH = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin";

/**
 * Each call kind, its binary and its hard deadline (§15.6 timeouts table, A-TIMEOUT). Kinds the table
 * does not name (attach, save, the host tools) carry the deadline their caller's own limit implies;
 * `docker-attach` (635 s) and `docker-save` (120 s) are S19's choices and wait for the lead's sign-off.
 */
export const SPAWN_KINDS = Object.freeze({
  /** Any docker call without its own row: info, inspect, ps, create, kill, rm, image inspect. */
  docker: { binary: "docker", deadlineMs: 30_000 },
  /** `docker info` in the quiescence check only (F.3 step 14, S17 round 3). */
  "docker-quiesce-info": { binary: "docker", deadlineMs: 10_000 },
  /** `docker start -a` of a command container: the 600 s command maximum, 5 s in-VM slack, 30 s for docker. */
  "docker-attach": { binary: "docker", deadlineMs: 635_000 },
  "docker-load": { binary: "docker", deadlineMs: 120_000 },
  /** `docker save` of the pinned image (Prepare); measured 0.47 s, held to the load deadline. */
  "docker-save": { binary: "docker", deadlineMs: 120_000 },
  /** C8 Prepare only, under fw-pull.nft (engine/image.ts). */
  "docker-pull": { binary: "docker", deadlineMs: 300_000 },
  "colima-start": { binary: "colima", deadlineMs: 180_000 },
  "colima-stop": { binary: "colima", deadlineMs: 60_000 },
  "colima-delete": { binary: "colima", deadlineMs: 60_000 },
  /** colima one-shots without their own row (status, version, list). */
  colima: { binary: "colima", deadlineMs: 60_000 },
  "colima-ssh": { binary: "colima", deadlineMs: 60_000 },
  /** `colima ssh` for P10's whole-disk VM search. */
  "colima-ssh-search": { binary: "colima", deadlineMs: 180_000 },
  limactl: { binary: "limactl", deadlineMs: 30_000 },
  lsof: { binary: "lsof", deadlineMs: 30_000 },
  ps: { binary: "ps", deadlineMs: 10_000 },
  /** One `cp -c` per folder of the include list (§15.5). */
  cp: { binary: "cp", deadlineMs: 600_000 },
  /** `caffeinate -s -t <n> -w <pid>` ends by itself; this only bounds a stuck one (runs are capped below a day). */
  caffeinate: { binary: "caffeinate", deadlineMs: 86_400_000 },
  osascript: { binary: "osascript", deadlineMs: 30_000 },
  tmutil: { binary: "tmutil", deadlineMs: 30_000 },
  /** C11 `brew install colima docker`, after an explicit yes. */
  brew: { binary: "brew", deadlineMs: 1_800_000 },
} as const satisfies Record<string, { readonly binary: SpawnBinary; readonly deadlineMs: number }>);

export type SpawnKind = keyof typeof SPAWN_KINDS;

/** P8's canary: the one extra env key a docker call may carry. */
const CANARY_KEY = /^FV_CANARY_[A-Za-z0-9]{6,32}$/;
const CANARY_VALUE = /^[A-Za-z0-9]{1,64}$/;
/** After the child exits, how long to wait for its pipes before giving up on them (never on a survivor). */
const EXIT_DRAIN_MS = 250;
const DEFAULT_MAX_OUTPUT_BYTES = 16 * 1024 * 1024;

export interface HostSpawnRequest {
  readonly kind: SpawnKind;
  /** argv[0]: must be the resolved absolute path of the kind's binary. */
  readonly file: string;
  readonly args: readonly string[];
  /** Must be exactly "/" (§15.3). Typed as string so the runtime check stays meaningful. */
  readonly cwd: string;
  readonly signal?: AbortSignal;
  /** Live output, as received. Output is also collected up to `maxOutputBytes` per stream. */
  readonly onOutput?: (stream: "stdout" | "stderr", chunk: Buffer) => void;
  /** Only `FV_CANARY_<rand>` keys, only on docker kinds (P8). */
  readonly extraEnv?: Readonly<Record<string, string>>;
  readonly maxOutputBytes?: number;
}

interface Collected {
  readonly stdout: string;
  readonly stderr: string;
  /** True when either stream passed `maxOutputBytes` and was cut. */
  readonly truncated: boolean;
  readonly ms: number;
}

export type SpawnOutcome =
  | ({ readonly kind: "exit"; readonly code: number | null; readonly signal: NodeJS.Signals | null } & Collected)
  /** The deadline passed; the whole process group got SIGKILL. A docker error for every caller. */
  | ({ readonly kind: "timeout"; readonly deadlineMs: number } & Collected)
  | ({ readonly kind: "aborted" } & Collected)
  /** The program could not be started (ENOENT, EACCES, …). */
  | { readonly kind: "spawn-error"; readonly code: string; readonly ms: number };

export interface HostSpawnerOptions {
  /** Realpaths of the projects a binary's realpath must stay outside of (§15.6), besides the work root and the sandboxes folder. Required: pass `[]` only where no project is involved. */
  readonly projectRoots: readonly string[];
  /** Defaults to process.platform. */
  readonly platform?: NodeJS.Platform;
  /** win32 only: %ProgramFiles%. Defaults to process.env.ProgramFiles when that is an absolute win32 path. */
  readonly programFiles?: string;
}

/**
 * Tests only, through `createHostSpawnerForTests` (tests/sandbox-host-spawn.test.ts checks no file in
 * src/ calls it): fake binary folders and shorter deadlines.
 */
export interface HostSpawnerTestOverrides {
  /** Replaces the fixed folders for some binaries (a scratch folder with a fake docker). PATH is never consulted either way. */
  readonly binaryFolders?: Partial<Readonly<Record<SpawnBinary, readonly string[]>>>;
  /** Shorter deadlines per kind. A value at or above the §15.6 deadline is ignored, so it can only tighten. */
  readonly shorterDeadlinesMs?: Partial<Readonly<Record<SpawnKind, number>>>;
}

type BuildOptions = HostSpawnerOptions & HostSpawnerTestOverrides;

export interface HostSpawner {
  /** The absolute path of a binary, resolved once at creation; undefined when not installed in its fixed folders. */
  resolve(binary: SpawnBinary): string | undefined;
  /** The env a binary's child gets (§15.6), without P8's canary. */
  envFor(binary: SpawnBinary): Readonly<Record<string, string>>;
  /** Freevibe's own Colima home, `<freevibeHome>/colima`. */
  readonly colimaHome: string;
  run(request: HostSpawnRequest): Promise<SpawnOutcome>;
}

/* ───────────────────────── Resolution ───────────────────────── */

function isInside(child: string, parent: string): boolean {
  const relative = path.relative(parent, child);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function realpathOrSelf(target: string): string {
  try {
    return realpathSync(target);
  } catch {
    return path.resolve(target);
  }
}

/** The realpath of `candidate` when it is an executable regular file outside every forbidden root. */
function usableBinary(candidate: string, forbidden: readonly string[]): string | undefined {
  try {
    const real = realpathSync(candidate);
    if (!statSync(real).isFile()) return undefined;
    accessSync(real, constants.X_OK);
    return forbidden.some((root) => isInside(real, root)) ? undefined : candidate;
  } catch {
    return undefined;
  }
}

/** %ProgramFiles% when it is an absolute win32 path; anything else finds no docker. */
function programFilesFor(options: BuildOptions, env: NodeJS.ProcessEnv): string | undefined {
  const value = options.programFiles ?? env.ProgramFiles;
  return value !== undefined && path.win32.isAbsolute(value) ? value : undefined;
}

function foldersFor(binary: SpawnBinary, options: BuildOptions, platform: NodeJS.Platform): readonly string[] {
  const override = options.binaryFolders?.[binary];
  if (override) return override;
  if (platform !== "win32") return POSIX_BINARY_FOLDERS[binary];
  const programFiles = programFilesFor(options, process.env);
  return binary === "docker" && programFiles !== undefined ? [path.win32.join(programFiles, "Docker", "Docker", "resources", "bin")] : [];
}

function resolveAll(options: BuildOptions, platform: NodeJS.Platform): ReadonlyMap<SpawnBinary, string> {
  const forbidden = [freevibeWorkRoot(), freevibePaths().sandboxes, ...options.projectRoots].map(realpathOrSelf);
  const pathApi = platform === "win32" ? path.win32 : path.posix;
  const suffix = platform === "win32" ? ".exe" : "";
  const entries = SPAWN_BINARIES.flatMap((binary): [SpawnBinary, string][] => {
    const folders = foldersFor(binary, options, platform).filter((folder) => pathApi.isAbsolute(folder));
    const found = folders.map((folder) => usableBinary(pathApi.join(folder, `${binary}${suffix}`), forbidden)).find((hit) => hit !== undefined);
    return found === undefined ? [] : [[binary, found]];
  });
  return new Map(entries);
}

/* ───────────────────────── Env, deadlines and guards ───────────────────────── */

/** The real home folder from the user database, not $HOME (§15.6 "HOME: <real home>"). */
function realHome(): string {
  try {
    const home = userInfo().homedir;
    return home.length > 0 ? home : homedir();
  } catch {
    return homedir();
  }
}

/** win32 needs SystemRoot for its network stack; it comes from the process only when it is an absolute path. */
function windowsSystemRoot(env: NodeJS.ProcessEnv): string {
  const value = env.SystemRoot;
  return value !== undefined && path.win32.isAbsolute(value) ? value : "C:\\Windows";
}

function baseEnv(platform: NodeJS.Platform, options: BuildOptions): Readonly<Record<string, string>> {
  const common = { HOME: realHome(), DOCKER_CONFIG: path.join(freevibePaths().sandboxes, "docker-config") };
  if (platform !== "win32") return Object.freeze({ PATH: POSIX_FIXED_PATH, ...common });
  return Object.freeze({ PATH: foldersFor("docker", options, platform).join(";"), ...common, SystemRoot: windowsSystemRoot(process.env) });
}

function buildEnv(binary: SpawnBinary, base: Readonly<Record<string, string>>, colimaHome: string): Readonly<Record<string, string>> {
  if (binary === "colima") return Object.freeze({ ...base, COLIMA_HOME: colimaHome });
  if (binary === "limactl") return Object.freeze({ ...base, LIMA_HOME: path.join(colimaHome, "_lima") });
  return base;
}

/** The deadline a call gets: the §15.6 value, or a test's shorter one (a longer, zero or non-finite value is ignored). */
export function effectiveDeadlineMs(kind: SpawnKind, shorter: number | undefined): number {
  const fixed = SPAWN_KINDS[kind].deadlineMs;
  return shorter !== undefined && Number.isFinite(shorter) && shorter > 0 && shorter < fixed ? shorter : fixed;
}

/** Throws unless `folder` exists and is a real folder (lstat: a symlink is refused). */
function requireRealFolder(folder: string, label: string): void {
  const isDir = ((): boolean => {
    try {
      const stat = lstatSync(folder);
      return stat.isDirectory() && !stat.isSymbolicLink();
    } catch {
      return false;
    }
  })();
  if (!isDir) throw new Error(`${label} ${folder} is missing or is a symlink: refusing to start it (Colima would fall back to ~/.colima).`);
}

function checkExtraEnv(binary: SpawnBinary, extra: Readonly<Record<string, string>> | undefined): Readonly<Record<string, string>> {
  if (extra === undefined) return {};
  const entries = Object.entries(extra);
  if (entries.length > 0 && binary !== "docker") throw new Error("Only a docker call may carry an extra env key (P8 canary).");
  for (const [key, value] of entries) {
    if (!CANARY_KEY.test(key) || !CANARY_VALUE.test(value)) throw new Error(`Env key ${JSON.stringify(key)} is not a P8 canary.`);
  }
  return Object.freeze({ ...extra });
}

/* ───────────────────────── Running ───────────────────────── */

interface Sink {
  push(chunk: Buffer): void;
  text(): string;
  readonly cut: () => boolean;
}

/** Collects up to `maxBytes`. The chunk list is local to this closure and never escapes, so it is pushed in place (linear, not quadratic). */
function sink(maxBytes: number): Sink {
  const chunks: Buffer[] = [];
  let size = 0;
  let cut = false;
  return {
    push(chunk) {
      const room = maxBytes - size;
      if (room <= 0) {
        cut = cut || chunk.length > 0;
        return;
      }
      const kept = chunk.length > room ? chunk.subarray(0, room) : chunk;
      cut = cut || kept.length < chunk.length;
      chunks.push(kept);
      size += kept.length;
    },
    text: () => Buffer.concat(chunks).toString("utf8"),
    cut: () => cut,
  };
}

function killGroup(pid: number | undefined, platform: NodeJS.Platform, kill: () => void): void {
  if (pid === undefined) return;
  try {
    if (platform === "win32") kill();
    else process.kill(-pid, "SIGKILL");
  } catch {
    // ESRCH: the group is already gone.
  }
}

interface Launch {
  readonly file: string;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly deadlineMs: number;
  readonly platform: NodeJS.Platform;
  readonly request: HostSpawnRequest;
}

function spawnChild({ file, args, env, platform }: Launch): ChildProcess {
  return spawn(file, [...args], {
    cwd: "/",
    env: { ...env },
    shell: false,
    detached: platform !== "win32",
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
}

function collectOutput(child: ChildProcess, request: HostSpawnRequest): () => Collected {
  const started = Date.now();
  const max = request.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
  const out = sink(max);
  const err = sink(max);
  child.stdout?.on("data", (chunk: Buffer) => {
    out.push(chunk);
    request.onOutput?.("stdout", chunk);
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    err.push(chunk);
    request.onOutput?.("stderr", chunk);
  });
  return () => ({ stdout: out.text(), stderr: err.text(), truncated: out.cut() || err.cut(), ms: Date.now() - started });
}

function launch(spec: Launch): Promise<SpawnOutcome> {
  const { request, platform, deadlineMs } = spec;
  // An abort that already happened starts nothing.
  if (request.signal?.aborted) return Promise.resolve({ kind: "aborted", stdout: "", stderr: "", truncated: false, ms: 0 });
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawnChild(spec);
    const collected = collectOutput(child, request);
    let settled = false;
    const finish = (outcome: SpawnOutcome): void => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      request.signal?.removeEventListener("abort", onAbort);
      child.stdout?.destroy();
      child.stderr?.destroy();
      resolve(outcome);
    };
    const stop = (): void => killGroup(child.pid, platform, () => child.kill("SIGKILL"));
    const onAbort = (): void => {
      stop();
      finish({ kind: "aborted", ...collected() });
    };
    const deadline = setTimeout(() => {
      stop();
      finish({ kind: "timeout", deadlineMs, ...collected() });
    }, deadlineMs);
    child.once("error", (error: NodeJS.ErrnoException) => finish({ kind: "spawn-error", code: error.code ?? "unknown", ms: Date.now() - started }));
    child.once("exit", (code, signal) => {
      // The program ended within its deadline: that is the outcome, whatever its pipes do next.
      clearTimeout(deadline);
      const done = (): void => finish({ kind: "exit", code, signal, ...collected() });
      // A background process that inherited the pipes must not hold the call open (S17 step 14).
      const drain = setTimeout(done, EXIT_DRAIN_MS);
      child.once("close", () => {
        clearTimeout(drain);
        done();
      });
    });
    request.signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function checkRequest(request: HostSpawnRequest, resolve: (binary: SpawnBinary) => string | undefined, colimaHome: string): { readonly binary: SpawnBinary; readonly file: string } {
  const spec: { readonly binary: SpawnBinary } | undefined = Object.hasOwn(SPAWN_KINDS, request.kind) ? SPAWN_KINDS[request.kind] : undefined;
  if (spec === undefined) throw new Error(`${JSON.stringify(request.kind)} is not a known spawn kind.`);
  const expected = resolve(spec.binary);
  if (expected === undefined || request.file !== expected) throw new Error(`${JSON.stringify(request.file)} is not the resolved ${spec.binary} binary: refusing to start it.`);
  if (request.cwd !== "/") throw new Error(`Sandbox-side programs start in "/" only, not ${JSON.stringify(request.cwd)} (§15.3).`);
  if (spec.binary === "colima" || spec.binary === "limactl") requireRealFolder(colimaHome, "COLIMA_HOME");
  if (spec.binary === "limactl") requireRealFolder(path.join(colimaHome, "_lima"), "LIMA_HOME");
  return { binary: spec.binary, file: expected };
}

function buildSpawner(options: BuildOptions): HostSpawner {
  const platform = options.platform ?? process.platform;
  const resolved = resolveAll(options, platform);
  const colimaHome = path.join(freevibeHome(), COLIMA_HOME_SUBPATH);
  const base = baseEnv(platform, options);
  const envFor = (binary: SpawnBinary): Readonly<Record<string, string>> => buildEnv(binary, base, colimaHome);
  const resolve = (binary: SpawnBinary): string | undefined => {
    if (!SPAWN_BINARIES.includes(binary)) throw new Error(`${JSON.stringify(binary)} is not a binary freevibe may start (§15.3).`);
    return resolved.get(binary);
  };
  return {
    resolve,
    envFor,
    colimaHome,
    run(request) {
      const { binary, file } = checkRequest(request, resolve, colimaHome);
      const env = Object.freeze({ ...envFor(binary), ...checkExtraEnv(binary, request.extraEnv) });
      const deadlineMs = effectiveDeadlineMs(request.kind, options.shorterDeadlinesMs?.[request.kind]);
      return launch({ file, args: request.args, env, deadlineMs, platform, request });
    },
  };
}

/**
 * Builds the spawner: binaries are resolved once, here, from the fixed folders only. S20 and S21 build
 * one per session with the project's realpath in `projectRoots`; detection passes `[]`.
 */
export function createHostSpawner(options: HostSpawnerOptions): HostSpawner {
  return buildSpawner({ projectRoots: options.projectRoots, platform: options.platform, programFiles: options.programFiles });
}

/** Tests only: a spawner with fake binary folders and shorter deadlines. Never called from src/. */
export function createHostSpawnerForTests(options: Partial<HostSpawnerOptions> & HostSpawnerTestOverrides = {}): HostSpawner {
  return buildSpawner({ ...options, projectRoots: options.projectRoots ?? [] });
}
