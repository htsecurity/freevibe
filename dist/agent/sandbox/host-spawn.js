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
import { spawn } from "node:child_process";
import { accessSync, constants, lstatSync, realpathSync, statSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import path from "node:path";
import { freevibeHome, freevibePaths, freevibeWorkRoot } from "../../lib/paths.js";
import { COLIMA_HOME_SUBPATH } from "./gate.js";
export const SPAWN_BINARIES = Object.freeze([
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
]);
const BREW_FOLDERS = Object.freeze(["/opt/homebrew/bin", "/usr/local/bin"]);
const DOCKER_POSIX_FOLDERS = Object.freeze([
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/bin",
    "/Applications/Docker.app/Contents/Resources/bin",
]);
/** Fixed folders per binary on macOS and Linux (§15.3 table; docker per §15.6). */
export const POSIX_BINARY_FOLDERS = Object.freeze({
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
});
/** P8's canary: the one extra env key a docker call may carry. */
const CANARY_KEY = /^FV_CANARY_[A-Za-z0-9]{6,32}$/;
const CANARY_VALUE = /^[A-Za-z0-9]{1,64}$/;
/** After the child exits, how long to wait for its pipes before giving up on them (never on a survivor). */
const EXIT_DRAIN_MS = 250;
const DEFAULT_MAX_OUTPUT_BYTES = 16 * 1024 * 1024;
/* ───────────────────────── Resolution ───────────────────────── */
function isInside(child, parent) {
    const relative = path.relative(parent, child);
    return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}
function realpathOrSelf(target) {
    try {
        return realpathSync(target);
    }
    catch {
        return path.resolve(target);
    }
}
/** The realpath of `candidate` when it is an executable regular file outside every forbidden root. */
function usableBinary(candidate, forbidden) {
    try {
        const real = realpathSync(candidate);
        if (!statSync(real).isFile())
            return undefined;
        accessSync(real, constants.X_OK);
        return forbidden.some((root) => isInside(real, root)) ? undefined : candidate;
    }
    catch {
        return undefined;
    }
}
/** %ProgramFiles% when it is an absolute win32 path; anything else finds no docker. */
function programFilesFor(options, env) {
    const value = options.programFiles ?? env.ProgramFiles;
    return value !== undefined && path.win32.isAbsolute(value) ? value : undefined;
}
function foldersFor(binary, options, platform) {
    const override = options.binaryFolders?.[binary];
    if (override)
        return override;
    if (platform !== "win32")
        return POSIX_BINARY_FOLDERS[binary];
    const programFiles = programFilesFor(options, process.env);
    return binary === "docker" && programFiles !== undefined ? [path.win32.join(programFiles, "Docker", "Docker", "resources", "bin")] : [];
}
function resolveAll(options, platform) {
    const forbidden = [freevibeWorkRoot(), freevibePaths().sandboxes, ...options.projectRoots].map(realpathOrSelf);
    const pathApi = platform === "win32" ? path.win32 : path.posix;
    const suffix = platform === "win32" ? ".exe" : "";
    const entries = SPAWN_BINARIES.flatMap((binary) => {
        const folders = foldersFor(binary, options, platform).filter((folder) => pathApi.isAbsolute(folder));
        const found = folders.map((folder) => usableBinary(pathApi.join(folder, `${binary}${suffix}`), forbidden)).find((hit) => hit !== undefined);
        return found === undefined ? [] : [[binary, found]];
    });
    return new Map(entries);
}
/* ───────────────────────── Env, deadlines and guards ───────────────────────── */
/** The real home folder from the user database, not $HOME (§15.6 "HOME: <real home>"). */
function realHome() {
    try {
        const home = userInfo().homedir;
        return home.length > 0 ? home : homedir();
    }
    catch {
        return homedir();
    }
}
/** win32 needs SystemRoot for its network stack; it comes from the process only when it is an absolute path. */
function windowsSystemRoot(env) {
    const value = env.SystemRoot;
    return value !== undefined && path.win32.isAbsolute(value) ? value : "C:\\Windows";
}
function baseEnv(platform, options) {
    const common = { HOME: realHome(), DOCKER_CONFIG: path.join(freevibePaths().sandboxes, "docker-config") };
    if (platform !== "win32")
        return Object.freeze({ PATH: POSIX_FIXED_PATH, ...common });
    return Object.freeze({ PATH: foldersFor("docker", options, platform).join(";"), ...common, SystemRoot: windowsSystemRoot(process.env) });
}
function buildEnv(binary, base, colimaHome) {
    if (binary === "colima")
        return Object.freeze({ ...base, COLIMA_HOME: colimaHome });
    if (binary === "limactl")
        return Object.freeze({ ...base, LIMA_HOME: path.join(colimaHome, "_lima") });
    return base;
}
/** The deadline a call gets: the §15.6 value, or a test's shorter one (a longer, zero or non-finite value is ignored). */
export function effectiveDeadlineMs(kind, shorter) {
    const fixed = SPAWN_KINDS[kind].deadlineMs;
    return shorter !== undefined && Number.isFinite(shorter) && shorter > 0 && shorter < fixed ? shorter : fixed;
}
/** Throws unless `folder` exists and is a real folder (lstat: a symlink is refused). */
function requireRealFolder(folder, label) {
    const isDir = (() => {
        try {
            const stat = lstatSync(folder);
            return stat.isDirectory() && !stat.isSymbolicLink();
        }
        catch {
            return false;
        }
    })();
    if (!isDir)
        throw new Error(`${label} ${folder} is missing or is a symlink: refusing to start it (Colima would fall back to ~/.colima).`);
}
function checkExtraEnv(binary, extra) {
    if (extra === undefined)
        return {};
    const entries = Object.entries(extra);
    if (entries.length > 0 && binary !== "docker")
        throw new Error("Only a docker call may carry an extra env key (P8 canary).");
    for (const [key, value] of entries) {
        if (!CANARY_KEY.test(key) || !CANARY_VALUE.test(value))
            throw new Error(`Env key ${JSON.stringify(key)} is not a P8 canary.`);
    }
    return Object.freeze({ ...extra });
}
/** Collects up to `maxBytes`. The chunk list is local to this closure and never escapes, so it is pushed in place (linear, not quadratic). */
function sink(maxBytes) {
    const chunks = [];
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
function killGroup(pid, platform, kill) {
    if (pid === undefined)
        return;
    try {
        if (platform === "win32")
            kill();
        else
            process.kill(-pid, "SIGKILL");
    }
    catch {
        // ESRCH: the group is already gone.
    }
}
function spawnChild({ file, args, env, platform }) {
    return spawn(file, [...args], {
        cwd: "/",
        env: { ...env },
        shell: false,
        detached: platform !== "win32",
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
    });
}
function collectOutput(child, request) {
    const started = Date.now();
    const max = request.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
    const out = sink(max);
    const err = sink(max);
    child.stdout?.on("data", (chunk) => {
        out.push(chunk);
        request.onOutput?.("stdout", chunk);
    });
    child.stderr?.on("data", (chunk) => {
        err.push(chunk);
        request.onOutput?.("stderr", chunk);
    });
    return () => ({ stdout: out.text(), stderr: err.text(), truncated: out.cut() || err.cut(), ms: Date.now() - started });
}
function launch(spec) {
    const { request, platform, deadlineMs } = spec;
    // An abort that already happened starts nothing.
    if (request.signal?.aborted)
        return Promise.resolve({ kind: "aborted", stdout: "", stderr: "", truncated: false, ms: 0 });
    return new Promise((resolve) => {
        const started = Date.now();
        const child = spawnChild(spec);
        const collected = collectOutput(child, request);
        let settled = false;
        const finish = (outcome) => {
            if (settled)
                return;
            settled = true;
            clearTimeout(deadline);
            request.signal?.removeEventListener("abort", onAbort);
            child.stdout?.destroy();
            child.stderr?.destroy();
            resolve(outcome);
        };
        const stop = () => killGroup(child.pid, platform, () => child.kill("SIGKILL"));
        const onAbort = () => {
            stop();
            finish({ kind: "aborted", ...collected() });
        };
        const deadline = setTimeout(() => {
            stop();
            finish({ kind: "timeout", deadlineMs, ...collected() });
        }, deadlineMs);
        child.once("error", (error) => finish({ kind: "spawn-error", code: error.code ?? "unknown", ms: Date.now() - started }));
        child.once("exit", (code, signal) => {
            // The program ended within its deadline: that is the outcome, whatever its pipes do next.
            clearTimeout(deadline);
            const done = () => finish({ kind: "exit", code, signal, ...collected() });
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
function checkRequest(request, resolve, colimaHome) {
    const spec = Object.hasOwn(SPAWN_KINDS, request.kind) ? SPAWN_KINDS[request.kind] : undefined;
    if (spec === undefined)
        throw new Error(`${JSON.stringify(request.kind)} is not a known spawn kind.`);
    const expected = resolve(spec.binary);
    if (expected === undefined || request.file !== expected)
        throw new Error(`${JSON.stringify(request.file)} is not the resolved ${spec.binary} binary: refusing to start it.`);
    if (request.cwd !== "/")
        throw new Error(`Sandbox-side programs start in "/" only, not ${JSON.stringify(request.cwd)} (§15.3).`);
    if (spec.binary === "colima" || spec.binary === "limactl")
        requireRealFolder(colimaHome, "COLIMA_HOME");
    if (spec.binary === "limactl")
        requireRealFolder(path.join(colimaHome, "_lima"), "LIMA_HOME");
    return { binary: spec.binary, file: expected };
}
function buildSpawner(options) {
    const platform = options.platform ?? process.platform;
    const resolved = resolveAll(options, platform);
    const colimaHome = path.join(freevibeHome(), COLIMA_HOME_SUBPATH);
    const base = baseEnv(platform, options);
    const envFor = (binary) => buildEnv(binary, base, colimaHome);
    const resolve = (binary) => {
        if (!SPAWN_BINARIES.includes(binary))
            throw new Error(`${JSON.stringify(binary)} is not a binary freevibe may start (§15.3).`);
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
export function createHostSpawner(options) {
    return buildSpawner({ projectRoots: options.projectRoots, platform: options.platform, programFiles: options.programFiles });
}
/** Tests only: a spawner with fake binary folders and shorter deadlines. Never called from src/. */
export function createHostSpawnerForTests(options = {}) {
    return buildSpawner({ ...options, projectRoots: options.projectRoots ?? [] });
}
