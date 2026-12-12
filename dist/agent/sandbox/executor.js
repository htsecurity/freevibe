import { randomBytes } from "node:crypto";
import { lstat, realpath, statfs } from "node:fs/promises";
import { isAbsolute, relative, sep } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { SingleFlight } from "../client/transport.js";
import { isInsideRoot } from "../fs/confine.js";
import { acquireCommandSlot } from "./command-slot.js";
import { containerArguments, verifyContainer } from "./container-args.js";
import { createColima } from "./engine/colima.js";
import { lostReasonFor } from "./engine/docker-cli.js";
import { createHostSpawner } from "./host-spawn.js";
import { createMintRegistry } from "./minted.js";
import { controlForLease } from "./probe.js";
import { holdQuiet, QUIET_WAIT_MS } from "./quiet-hold.js";
import { assertSandboxRoots, parkWorkspace, requireWorkspaceRoots, workspacePaths } from "./workspace/layout.js";
const executors = createMintRegistry();
export const isMintedExecutor = executors.isMinted;
const MAX_COMMAND_OUTPUT = 50 * 1024 ** 2;
const MAX_LIVE_LINE = 64 * 1024;
const GIB = 1024 ** 3;
const MIN_DISK_BYTES = 3_000_000_000;
const refused = (reason) => ({ kind: "refused", failure: { kind: "lost", reason } });
function noRun(signal, output) {
    return { kind: "ran", result: { exitCode: null, timedOut: false, interrupted: signal.aborted, output, droppedBytes: 0, ms: 0 } };
}
async function freeBytes(folder) {
    const stats = await statfs(folder);
    return stats.bavail * stats.bsize;
}
class CommandOutput {
    #chunks = [];
    #decoders = { stdout: new StringDecoder("utf8"), stderr: new StringDecoder("utf8") };
    #pending = { stdout: "", stderr: "" };
    #bytes = 0;
    #dropped = 0;
    #onLine;
    #overflow;
    constructor(onLine, overflow) {
        this.#onLine = onLine;
        this.#overflow = overflow;
    }
    add(stream, chunk) {
        const keep = Math.max(0, Math.min(MAX_COMMAND_OUTPUT - this.#bytes, chunk.length));
        if (keep) {
            const part = chunk.subarray(0, keep);
            this.#chunks.push(part);
            this.#bytes += keep;
            if (this.#onLine) {
                const lines = `${this.#pending[stream]}${this.#decoders[stream].write(part)}`.split("\n");
                this.#pending[stream] = (lines.pop() ?? "").slice(-MAX_LIVE_LINE);
                for (const line of lines)
                    this.#onLine(line.slice(0, MAX_LIVE_LINE));
            }
        }
        this.#dropped += chunk.length - keep;
        if (this.#dropped)
            this.#overflow();
    }
    finish() {
        for (const stream of ["stdout", "stderr"]) {
            const tail = `${this.#pending[stream]}${this.#decoders[stream].end()}`;
            if (tail)
                this.#onLine?.(tail.slice(0, MAX_LIVE_LINE));
        }
        return { output: Buffer.concat(this.#chunks, this.#bytes).toString("utf8"), droppedBytes: this.#dropped };
    }
}
export async function createSandboxExecutor(options) {
    const { lease } = options;
    const control = controlForLease(lease);
    if (!control || lease.status() !== "active")
        throw new Error("An active, verified sandbox lease is required.");
    const { docker, colima, image } = control;
    const paths = workspacePaths(options.id);
    const projectRoot = await realpath(options.projectRoot);
    await requireWorkspaceRoots();
    await assertSandboxRoots(projectRoot, paths.workspace);
    const root = await realpath(paths.workspace);
    const [active, run, work] = await Promise.all([realpath(paths.activeDir), realpath(paths.runDir), lstat(paths.workspace)]);
    if (active !== paths.activeDir || run !== paths.runDir || !work.isDirectory() || (await lstat(paths.nonce)).isSymbolicLink()) {
        throw new Error("The sandbox workspace has unsafe mount paths.");
    }
    const processInfo = colima ?? createColima(createHostSpawner({ projectRoots: [projectRoot] }));
    const lock = new SingleFlight();
    const lifetime = new AbortController();
    const initialContainers = await docker.psByLabel(`freevibe.sandbox=${options.id}`);
    if (!initialContainers.ok || initialContainers.value.length > 0)
        throw new Error("Existing sandbox containers must be removed before running.");
    let sequence = 0;
    let idle = true;
    let disposed = false;
    let running;
    const jobPrefix = randomBytes(4).toString("hex");
    const tell = (event) => { options.emit?.(event); };
    const lost = (reason) => {
        if (lease.status() === "active") {
            control.lose(reason);
            tell({ kind: "lost", reason });
        }
        return refused(lease.lostReason() ?? reason);
    };
    const identity = async (signal) => {
        if (lease.status() === "lost")
            return lease.lostReason() ?? "docker-error";
        const info = await docker.info({ signal });
        if (!info.ok)
            return lostReasonFor(info.error);
        if (info.value.ID !== lease.engineId)
            return "engine-changed";
        if (lease.tier === "vm-dedicated") {
            const pid = await colima?.readHostAgentPid();
            if (!pid)
                return "vm-stopped";
            if (pid !== lease.vm.hostagentPid || await colima?.processStartedAt(pid) !== lease.vm.hostagentStartedAt)
                return "vm-changed";
        }
        return undefined;
    };
    const clearContainer = async (name) => {
        await docker.run(["rm", "-f", name]);
        const remainder = await docker.psByLabel(`freevibe.sandbox=${options.id}`);
        return remainder.ok && remainder.value.length === 0;
    };
    const runCommand = async (request, signal) => {
        const initialError = await identity(signal);
        if (signal.aborted)
            return noRun(signal, "Command interrupted before starting.");
        if (initialError)
            return lost(initialError);
        const cwd = await realpath(request.cwd).catch(() => undefined);
        if (!cwd || !isInsideRoot(root, cwd) || !isInsideRoot(root, request.cwd) || !(await lstat(cwd)).isDirectory()) {
            return noRun(signal, "The command folder is outside the sandbox workspace.");
        }
        const folder = relative(root, cwd);
        if (isAbsolute(folder))
            return noRun(signal, "The command folder is outside the sandbox workspace.");
        const disk = await freeBytes(root);
        if (disk < MIN_DISK_BYTES)
            return { kind: "refused", failure: { kind: "disk-space", freeBytes: disk } };
        const requestedMs = Number.isFinite(request.timeoutMs) && request.timeoutMs > 0 ? request.timeoutMs : 120_000;
        const timeoutMs = Math.max(1, Math.min(600_000, requestedMs, options.maxCommandMs ?? 600_000));
        const name = `fv-${options.id}-${jobPrefix}-${++sequence}`;
        const network = options.getNetwork?.() ?? options.network ?? "none";
        const args = containerArguments({
            id: options.id, name, imageId: lease.imageId, workspace: root, runDir: run,
            relativeCwd: folder.split(sep).join("/"), command: request.command, timeoutMs, network,
        });
        const cancel = new AbortController();
        const attachedSignal = AbortSignal.any([signal, cancel.signal]);
        running = { name, cancel };
        idle = false;
        let reason;
        let result = noRun(signal, "The sandbox command could not start.");
        try {
            const created = await docker.run(args.argv, { signal: attachedSignal });
            if (!created.ok && !attachedSignal.aborted)
                reason = lostReasonFor(created.error);
            if (created.ok && !attachedSignal.aborted) {
                tell({ kind: "command-container", state: "created" });
                const config = await docker.inspectContainer(name);
                if (!config.ok)
                    reason = lostReasonFor(config.error);
                else if (!verifyContainer(config.value, image, args))
                    reason = "inspect-mismatch";
                else if (!attachedSignal.aborted)
                    result = await attachCommand({ request, attachedSignal, cancel, name, timeoutMs, disk, docker, root, tell });
            }
        }
        catch {
            reason = "docker-error";
        }
        finally {
            running = undefined;
            idle = await clearContainer(name).catch(() => false);
            if (idle)
                tell({ kind: "command-container", state: "removed" });
            else
                reason ??= "docker-error";
        }
        if (reason)
            return lost(reason);
        if (result.kind === "refused" && result.failure.kind === "lost")
            return lost(result.failure.reason);
        return result;
    };
    const executor = {
        kind: "sandbox",
        id: options.id,
        root,
        projectRoot,
        lease,
        shellLabel: options.network === "bridge" ? "/bin/bash (sandbox online)" : "/bin/bash (isolated copy)",
        promptNote: options.network === "bridge"
            ? "Commands run in a persistent isolated Linux sandbox (/work) with internet access enabled. You may install packages (npm, pip) and fetch docs automatically. .env and host credentials stay isolated. Work only in /work. Report relative paths and remind the user to apply changes. Never look for files on the host."
            : "Files and commands are confined to an isolated copy. The copy has no internet, credentials, or installed dependencies. Do not fetch or install packages. Review is required before changes reach the original project. Report paths relative to /work. Never look for files on the host.",
        quiescent: () => idle && !disposed && lease.status() === "active",
        whileQuiescent: (work) => holdQuiet({
            lock,
            waitMs: QUIET_WAIT_MS,
            idle: () => idle && !disposed && running === undefined && lease.status() === "active",
            noContainers: async () => {
                const listed = await docker.psByLabel(`freevibe.sandbox=${options.id}`);
                return listed.ok && listed.value.length === 0;
            },
        }, work),
        async run(request) {
            const signal = AbortSignal.any([request.signal, lifetime.signal]);
            const release = await lock.acquire(signal);
            if (!release)
                return noRun(signal, "Command interrupted before starting.");
            let releaseSlot;
            try {
                releaseSlot = await acquireCommandSlot(signal, processInfo.processStartedAt, () => tell({ kind: "command-container", state: "queued" }));
                if (!releaseSlot)
                    return noRun(signal, "Command interrupted while waiting for the sandbox.");
                return await runCommand(request, signal);
            }
            catch {
                return lost("docker-error");
            }
            finally {
                try {
                    await releaseSlot?.();
                }
                finally {
                    release();
                }
            }
        },
        async stop() {
            const activeCommand = running;
            if (!activeCommand)
                return;
            activeCommand.cancel.abort();
            await docker.run(["kill", activeCommand.name]);
            const release = await lock.acquire(new AbortController().signal);
            release?.();
        },
        async dispose() {
            if (disposed)
                return;
            lifetime.abort();
            const release = await lock.acquire(new AbortController().signal);
            try {
                if (disposed)
                    return;
                const remaining = await docker.psByLabel(`freevibe.sandbox=${options.id}`);
                if (!remaining.ok)
                    throw new Error("Could not confirm the sandbox is stopped.");
                for (const container of remaining.value)
                    await docker.run(["rm", "-f", container.ID]);
                const cleaned = await docker.psByLabel(`freevibe.sandbox=${options.id}`);
                if (!cleaned.ok || cleaned.value.length > 0)
                    throw new Error("Could not clean the sandbox command containers.");
                idle = true;
                await parkWorkspace(paths, () => idle);
                disposed = true;
            }
            finally {
                release?.();
            }
        },
    };
    return executors.mint(executor);
}
async function attachCommand(options) {
    const { request, attachedSignal, cancel, name, timeoutMs, disk, docker, root, tell } = options;
    const started = Date.now();
    let timedOut = false;
    let diskGuard = false;
    const output = new CommandOutput(request.onOutputLine, () => cancel.abort());
    const timer = setTimeout(() => { timedOut = true; cancel.abort(); }, timeoutMs);
    const diskWatcher = setInterval(() => {
        void freeBytes(root).then((free) => {
            if (free < MIN_DISK_BYTES || free < disk - 2 * GIB) {
                diskGuard = true;
                cancel.abort();
            }
        }).catch(() => { diskGuard = true; cancel.abort(); });
    }, 1_000);
    tell({ kind: "command-container", state: "started" });
    try {
        const attached = await docker.attach(name, { signal: attachedSignal, onOutput: (stream, chunk) => output.add(stream, chunk) });
        if (attachedSignal.aborted)
            await docker.run(["kill", name]);
        const snapshot = await docker.inspectContainer(name);
        if (!snapshot.ok)
            return refused(lostReasonFor(snapshot.error));
        if (snapshot.value.State.Running)
            return refused("docker-error");
        const status = snapshot.value.State.Status;
        if (!attachedSignal.aborted && status !== "exited")
            return refused(attached.ok ? "docker-error" : lostReasonFor(attached.error));
        return { kind: "ran", result: {
                ...output.finish(), exitCode: attachedSignal.aborted ? null : snapshot.value.State.ExitCode, timedOut,
                interrupted: attachedSignal.aborted && !timedOut && !diskGuard, diskGuard, ms: Date.now() - started,
            } };
    }
    finally {
        clearTimeout(timer);
        clearInterval(diskWatcher);
    }
}
export async function sweepOrphanContainers(docker, now = Date.now()) {
    const listed = await docker.psByLabel("freevibe.kind=command");
    if (!listed.ok)
        return 0;
    let count = 0;
    for (const entry of listed.value) {
        const created = Date.parse(entry.CreatedAt);
        if (Number.isFinite(created) && now - created > 15 * 60_000 && (await docker.run(["rm", "-f", entry.ID])).ok)
            count += 1;
    }
    return count;
}
