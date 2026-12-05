import { randomBytes } from "node:crypto";
import { lstat, mkdir, readFile, readdir, realpath, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { isNotFound, writeFileAtomic } from "../../lib/fsx.js";
import { freevibeHome, freevibePaths, freevibeWorkRoot } from "../../lib/paths.js";
import { acquireCommandSlot } from "./command-slot.js";
import { createColima } from "./engine/colima.js";
import { detectEngine } from "./engine/detect.js";
import { createDockerCli, localEngineSocket } from "./engine/docker-cli.js";
import { checkPinnedImage, loadTarball, pullPinnedImage, saveTarball } from "./engine/image.js";
import { createSandboxExecutor, sweepOrphanContainers } from "./executor.js";
import { UNATTENDED_GATE_PASSED } from "./gate.js";
import { createHostSpawner } from "./host-spawn.js";
import { probeSandbox } from "./probe.js";
import { copyProject } from "./workspace/copy-in.js";
import { assertPrivateDirectory, ensureWorkspaceRoots, parkWorkspace, prepareSandboxNonce, sandboxFolderRefusal, unparkWorkspace, workspacePaths, } from "./workspace/layout.js";
import { readWorkspaceManifest } from "./workspace/manifest.js";
const userSchema = z.object({ pid: z.number().int().positive(), started: z.string().min(1) });
const runnerSchema = z.object({ pid: z.number().int().positive(), runId: z.string().min(1) });
const engineSchema = z.object({ engineId: z.string().min(1) });
const rejected = (failure) => ({ ok: false, failure });
async function optionalRecord(file, schema) {
    try {
        const info = await lstat(file);
        if (!info.isFile() || info.nlink !== 1 || info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0 || info.size > 4_096) {
            throw new Error("Unsafe sandbox state file.");
        }
        return schema.parse(JSON.parse(await readFile(file, "utf8")));
    }
    catch (error) {
        if (isNotFound(error))
            return undefined;
        throw error;
    }
}
async function listVmUsers(directory, colima) {
    const live = [];
    for (const name of await readdir(directory)) {
        if (!/^\d+-[0-9a-f]{12}$/.test(name))
            throw new Error("Invalid Freevibe VM user record.");
        const file = join(directory, name);
        const holder = await optionalRecord(file, userSchema);
        if (!holder)
            continue;
        if (await colima.processStartedAt(holder.pid) === holder.started)
            live.push(file);
        else
            await unlink(file);
    }
    return live;
}
async function imageArchive() {
    const directory = join(freevibePaths().sandboxes, "image");
    const files = await readdir(directory).catch((error) => {
        if (isNotFound(error))
            return [];
        throw error;
    });
    if (!files.length)
        return undefined;
    await assertPrivateDirectory(directory);
    for (const name of files.sort()) {
        if (!/^[0-9a-f]{64}\.tar$/.test(name))
            continue;
        const file = join(directory, name);
        const info = await lstat(file);
        if (info.isFile() && info.nlink === 1 && info.uid === process.getuid?.() && (info.mode & 0o077) === 0)
            return file;
    }
    return undefined;
}
async function reserveVm(options, root, signal) {
    const { sandboxes } = freevibePaths();
    const spawner = createHostSpawner({ projectRoots: [root] });
    const colima = createColima(spawner);
    const detect = () => detectEngine({ spawner, platform: process.platform, arch: process.arch, home: homedir(), freevibeHome: freevibeHome() });
    const unlock = await acquireCommandSlot(signal, colima.processStartedAt);
    if (!unlock)
        return rejected({ kind: "lost", reason: "timeout" });
    const usersDir = join(sandboxes, "vm-users");
    const engineFile = join(sandboxes, "engine.json");
    let userFile;
    let startedHere = false;
    let finished = false;
    try {
        const runner = await optionalRecord(join(sandboxes, "runner.lock"), runnerSchema);
        if (runner && (!options.unattended || runner.runId !== options.id || runner.pid !== process.pid))
            return rejected({ kind: "vm-busy", runId: runner.runId });
        if (options.unattended && !runner)
            return rejected({ kind: "vm-busy", runId: options.id });
        await mkdir(usersDir, { recursive: true, mode: 0o700 });
        await assertPrivateDirectory(usersDir);
        const vmUsers = await listVmUsers(usersDir, colima);
        if (options.unattended && vmUsers.length)
            return rejected({ kind: "vm-busy", runId: options.id });
        const result = await detect();
        const canStart = process.platform === "darwin" && process.arch === "arm64" && spawner.resolve("colima") && spawner.resolve("docker");
        const dedicated = (result.ok && result.engine.tier === "vm-dedicated") || (options.prepareImage && Boolean(canStart));
        if (options.unattended && (!dedicated || !UNATTENDED_GATE_PASSED)) {
            return rejected({ kind: "unattended-unavailable", why: dedicated ? "gate-closed" : "tier" });
        }
        if (!dedicated) {
            if (!result.ok)
                return rejected(result.failure);
            if (!result.engine.endpoint)
                return rejected({ kind: "engine-stopped", engine: result.engine.kind });
            const { dockerBin, socket } = result.engine.endpoint;
            finished = true;
            return { ok: true, reservation: { docker: createDockerCli(spawner, dockerBin, socket), ownsDedicatedVm: false, close: async () => undefined } };
        }
        const socket = localEngineSocket(`unix://${colima.paths.socket}`, { home: homedir(), freevibeHome: freevibeHome() });
        const dockerBin = spawner.resolve("docker");
        if (!dockerBin || !socket.ok)
            return rejected({ kind: "no-engine" });
        const docker = createDockerCli(spawner, dockerBin, socket.socket);
        const previous = await optionalRecord(engineFile, engineSchema);
        const archive = await imageArchive();
        if (options.unattended && !archive)
            return rejected({ kind: "image-missing" });
        const status = await colima.status();
        if (!status.ok)
            return rejected({ kind: "engine-stopped", engine: "colima-freevibe" });
        const before = status.value === "running" ? await docker.info({ signal }) : undefined;
        if (options.unattended && status.value !== "absent") {
            if (!(await colima.deleteWithData()).ok)
                return rejected({ kind: "engine-stopped", engine: "colima-freevibe" });
        }
        if (status.value !== "running" || options.unattended) {
            if (signal.aborted || !(await colima.start({ workRoot: freevibeWorkRoot() })).ok)
                return rejected({ kind: "engine-stopped", engine: "colima-freevibe" });
            startedHere = true;
        }
        const running = await docker.info({ signal });
        if (!running.ok)
            return rejected({ kind: "engine-stopped", engine: "colima-freevibe" });
        if (options.unattended) {
            if (running.value.Containers !== 0 || running.value.Images !== 0 || running.value.ID === (before?.ok ? before.value.ID : previous?.engineId)) {
                return rejected({ kind: "lost", reason: "engine-changed" });
            }
        }
        else if (previous && running.value.ID !== previous.engineId && !options.prepareImage) {
            return rejected({ kind: "lost", reason: "engine-changed" });
        }
        const pinned = await checkPinnedImage(docker);
        if (!pinned.ok) {
            const ready = archive ? await loadTarball(docker, archive) : options.prepareImage ? await pullPinnedImage(docker, colima) : undefined;
            if (!ready?.ok)
                return rejected({ kind: ready ? "image-mismatch" : "image-missing" });
        }
        await writeFileAtomic(engineFile, `${JSON.stringify({ engineId: running.value.ID })}\n`, 0o600);
        const started = await colima.processStartedAt(process.pid);
        if (!started)
            return rejected({ kind: "no-engine" });
        userFile = join(usersDir, `${process.pid}-${randomBytes(6).toString("hex")}`);
        await writeFile(userFile, JSON.stringify({ pid: process.pid, started }), { flag: "wx", mode: 0o600 });
        const holder = userFile;
        finished = true;
        let released = false;
        return { ok: true, reservation: {
                docker,
                ownsDedicatedVm: true,
                async close() {
                    if (released)
                        return;
                    const done = await acquireCommandSlot(new AbortController().signal, colima.processStartedAt);
                    try {
                        if (released)
                            return;
                        await unlink(holder);
                        released = true;
                        if (!(await listVmUsers(usersDir, colima)).length && !(await colima.stop()).ok)
                            throw new Error("The Freevibe VM did not stop.");
                    }
                    finally {
                        await done?.();
                    }
                },
            } };
    }
    finally {
        try {
            if (!finished) {
                if (userFile)
                    await unlink(userFile).catch(() => undefined);
                if (startedHere && !(await listVmUsers(usersDir, colima)).length)
                    await colima.stop();
            }
        }
        finally {
            await unlock();
        }
    }
}
export async function openSandboxSession(options) {
    const paths = workspacePaths(options.id);
    const root = await realpath(options.projectRoot);
    const reason = await sandboxFolderRefusal(root);
    if (reason)
        return rejected({ kind: "folder", reason });
    const signal = options.signal ?? new AbortController().signal;
    await ensureWorkspaceRoots(createHostSpawner({ projectRoots: [root] }));
    const reserved = await reserveVm(options, root, signal);
    if (!reserved.ok)
        return reserved;
    const { reservation } = reserved;
    let exposed = false;
    let done = false;
    try {
        await sweepOrphanContainers(reservation.docker);
        options.emit?.({ kind: "probe-start" });
        const info = await reservation.docker.info({ signal });
        if (!info.ok)
            return rejected({ kind: "probe", item: "P1" });
        const probe = await probeSandbox({ projectRoot: root, gatewayPort: options.gatewayPort, expectedEngineId: info.value.ID, signal });
        options.emit?.(probe.ok ? { kind: "probe-done", ok: true } : {
            kind: "probe-done", ok: false, ...(probe.failure.kind === "probe" ? { failed: probe.failure.item } : {}),
        });
        if (!probe.ok)
            return rejected(probe.failure);
        if (options.unattended && probe.lease.grade !== "auto")
            return rejected({ kind: "unattended-unavailable", why: "gate-closed" });
        if (options.prepareImage && reservation.ownsDedicatedVm && !(await saveTarball(reservation.docker, join(freevibePaths().sandboxes, "image"))).ok) {
            return rejected({ kind: "image-mismatch" });
        }
        let manifest;
        if (options.resume) {
            manifest = await readWorkspaceManifest(paths);
            if (manifest.projectRoot !== root)
                return rejected({ kind: "copy-changed" });
            await unparkWorkspace(paths);
        }
        else {
            const copied = await copyProject({ projectRoot: root, id: options.id, existingRunState: options.unattended });
            if (!copied.ok)
                return copied;
            manifest = copied.manifest;
        }
        exposed = true;
        await prepareSandboxNonce(paths);
        const executor = await createSandboxExecutor({ id: options.id, projectRoot: root, lease: probe.lease, maxCommandMs: options.maxCommandMs, emit: options.emit });
        done = true;
        return {
            ok: true, executor, paths, manifest,
            async recheck() {
                if (!executor.quiescent())
                    return false;
                const updated = await probeSandbox({ projectRoot: root, gatewayPort: options.gatewayPort, expectedEngineId: probe.lease.engineId, signal });
                if (!updated.ok || updated.lease.tier !== probe.lease.tier || updated.lease.grade !== probe.lease.grade)
                    return false;
                return updated.lease.vm?.bootId === probe.lease.vm?.bootId && updated.lease.vm?.hostagentStartedAt === probe.lease.vm?.hostagentStartedAt;
            },
            async close() {
                await executor.dispose();
                await reservation.close();
            },
        };
    }
    finally {
        if (!done) {
            if (exposed)
                await parkWorkspace(paths, () => true);
            await reservation.close();
        }
    }
}
