import { createHash } from "node:crypto";
import { lstat, mkdir, opendir, realpath, rename, rm } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { freevibeHome, freevibePaths, freevibeWorkRoot } from "../../lib/paths.js";
import { acquireProcessLock } from "../../lib/process-lock.js";
import { TREE_SKIP_DIRS } from "../../lib/tree-skip.js";
import { deniedByName, foldName } from "../fs/deny.js";
import { replaceFileNoFollow } from "./apply-write.js";
import { readTreeFileNoFollow } from "./copy-read.js";
import { createColima } from "./engine/colima.js";
import { createHostSpawner } from "./host-spawn.js";
import { openSandboxSession } from "./session.js";
import { workspacePaths } from "./workspace/layout.js";
import { lstatIfPresent } from "./workspace/safe-fs.js";
export function sandboxIdForProject(projectRoot) {
    const hash = createHash("sha256").update(path.resolve(projectRoot)).digest("hex").slice(0, 12);
    return `sb-${hash}`;
}
/** Files larger than this are left out of the diff and never applied. */
const MAX_TREE_FILE_BYTES = 2 * 1024 * 1024;
const sha256Of = (data) => createHash("sha256").update(data).digest("hex");
/** A skip folder (node_modules, .venv…) in any case: on a case-insensitive disk `NODE_MODULES` is node_modules. */
const isSkipFolder = (name) => TREE_SKIP_DIRS.has(foldName(name));
/** Every small regular file under the real `root`, read without following a link anywhere (copy-read.ts). */
async function collectFiles(root, rel = "", out = new Map()) {
    const dir = await opendir(path.join(root, rel)).catch(() => undefined);
    if (!dir)
        return out;
    for await (const entry of dir) {
        if (isSkipFolder(entry.name))
            continue;
        const nextRel = rel ? `${rel}/${entry.name}` : entry.name;
        const full = path.join(root, nextRel);
        if (deniedByName(full) !== undefined)
            continue;
        const stat = await lstat(full).catch(() => undefined);
        if (!stat || stat.isSymbolicLink())
            continue;
        if (stat.isDirectory()) {
            await collectFiles(root, nextRel, out);
        }
        else if (stat.isFile() && stat.size <= MAX_TREE_FILE_BYTES) {
            const content = await readTreeFileNoFollow(root, nextRel, { maxBytes: MAX_TREE_FILE_BYTES });
            if (content)
                out.set(nextRel, content);
        }
    }
    return out;
}
const realOrResolved = (dir) => realpath(dir).catch(() => path.resolve(dir));
/**
 * The copy's added, modified and deleted files against the project. It reads the copy by path: for an
 * open sandbox, call it inside the executor's whileQuiescent hold (S1 review R2-01), as /sandbox does.
 */
export async function diffSandboxWorkspace(projectRoot, sandboxRoot) {
    const [realRoot, realCopy] = await Promise.all([realOrResolved(projectRoot), realOrResolved(sandboxRoot)]);
    const [hostFiles, sandboxFiles] = await Promise.all([collectFiles(realRoot), collectFiles(realCopy)]);
    const diffs = [];
    for (const [rel, buf] of sandboxFiles) {
        const orig = hostFiles.get(rel);
        if (!orig)
            diffs.push({ path: rel, kind: "added", bytes: buf.byteLength, sha256: sha256Of(buf) });
        else if (!orig.equals(buf))
            diffs.push({ path: rel, kind: "modified", bytes: buf.byteLength, sha256: sha256Of(buf) });
    }
    for (const [rel, buf] of hostFiles) {
        if (!sandboxFiles.has(rel))
            diffs.push({ path: rel, kind: "deleted", bytes: buf.byteLength });
    }
    return diffs.sort((a, b) => a.path.localeCompare(b.path));
}
async function applyEntry(realRoot, realCopy, entry, options) {
    const { expected } = options;
    if (entry.kind === "deleted")
        return "deleted";
    if (deniedByName(path.resolve(realRoot, entry.path)) !== undefined || entry.path.split("/").some(isSkipFolder))
        return "denied";
    const data = await readTreeFileNoFollow(realCopy, entry.path, { maxBytes: MAX_TREE_FILE_BYTES, ...(options.beforeCopyOpen ? { beforeOpen: options.beforeCopyOpen } : {}) });
    if (!data)
        return "unreadable";
    if (expected.get(entry.path) !== sha256Of(data))
        return "changed-after-review";
    await options.beforeWrite?.();
    const written = await replaceFileNoFollow(realRoot, entry.path, data);
    return written.ok ? undefined : written.reason;
}
/**
 * Applies the copy's added and modified files to the project (web spec §7.5 step 5). Everything runs
 * inside the copy's quiescence hold (S1 review R2-01): nothing is read when the sandbox cannot be
 * confirmed quiet (`{ busy: true }`). The diff is recomputed now; each copy file is read without following
 * a link anywhere (copy-read.ts) and written only when its bytes hash to the reviewed `expected` value;
 * each write is symlink-safe (apply-write.ts), so a link in the project (a file or a folder on the way) is
 * skipped as `real-path-symlink` instead of being written through.
 */
export async function applySandboxWorkspace(projectRoot, copy, options) {
    const held = await copy.whileQuiescent(() => applyQuietCopy(projectRoot, copy.root, options));
    return held.ok ? held.value : { busy: true };
}
async function applyQuietCopy(projectRoot, sandboxRoot, options) {
    const [realRoot, realCopy] = await Promise.all([realpath(projectRoot), realpath(sandboxRoot)]);
    const diffs = await diffSandboxWorkspace(realRoot, realCopy);
    const wanted = options.onlyPaths ? new Set(options.onlyPaths) : undefined;
    const applied = [];
    const skips = [];
    for (const entry of diffs) {
        if (wanted && !wanted.has(entry.path))
            continue;
        const reason = await applyEntry(realRoot, realCopy, entry, options);
        if (reason === undefined)
            applied.push(entry.path);
        else
            skips.push({ path: entry.path, reason });
    }
    return { applied, skipped: skips.map((skip) => skip.path), skips };
}
export async function hasExistingSandbox(projectRoot) {
    const id = sandboxIdForProject(projectRoot);
    const paths = workspacePaths(id);
    const [manifest, parked, active] = await Promise.all([
        lstatIfPresent(paths.manifest),
        lstatIfPresent(paths.parkedWorkspace),
        lstatIfPresent(paths.workspace),
    ]);
    return Boolean(manifest && (parked?.isDirectory() || active?.isDirectory()));
}
/** The lock a session holds on its project's sandbox copy while open; beside its state folder, which `fresh` deletes. */
export function sandboxOpenLockFile(projectRoot) {
    return path.join(freevibePaths().sandboxes, `${sandboxIdForProject(projectRoot)}.open.lock`);
}
async function claimSandbox(projectRoot) {
    await mkdir(freevibePaths().sandboxes, { recursive: true, mode: 0o700 });
    const taken = await acquireProcessLock(sandboxOpenLockFile(projectRoot), { sandbox: sandboxIdForProject(projectRoot) });
    return taken.ok ? { release: () => taken.lock.release() } : { inUse: { pid: taken.holder?.pid ?? 0 } };
}
/**
 * Opens (or resumes) the project's persistent sandbox. RF-5: one session per copy, across processes. The
 * claim is taken before anything touches the copy (`fresh`'s delete, the active → parked move), held
 * while the session is open and released by its close() or by a failed open.
 */
export async function openPersistentSandbox(options) {
    const claim = await claimSandbox(options.projectRoot);
    if ("inUse" in claim)
        return { ok: false, inUse: claim.inUse };
    let opened;
    try {
        opened = await openClaimedSandbox(options);
    }
    finally {
        if (!opened?.ok)
            await claim.release();
    }
    if (!opened.ok)
        return opened;
    const session = opened;
    return {
        ...session,
        networkMode: () => session.networkMode(),
        setNetwork: (mode) => session.setNetwork(mode),
        recheck: () => session.recheck(),
        close: async () => {
            try {
                await session.close();
            }
            finally {
                await claim.release();
            }
        },
    };
}
async function openClaimedSandbox(options) {
    const id = sandboxIdForProject(options.projectRoot);
    const paths = workspacePaths(id);
    if (options.fresh) {
        await rm(paths.activeDir, { recursive: true, force: true }).catch(() => undefined);
        await rm(paths.stateDir, { recursive: true, force: true }).catch(() => undefined);
    }
    const resume = !options.fresh && await hasExistingSandbox(options.projectRoot);
    if (resume && (await lstatIfPresent(paths.workspace))?.isDirectory() && !(await lstatIfPresent(paths.parkedWorkspace))) {
        await mkdir(paths.parkedDir, { recursive: true, mode: 0o700 });
        await rename(paths.workspace, paths.parkedWorkspace).catch(() => undefined);
        await rm(paths.activeDir, { recursive: true, force: true }).catch(() => undefined);
    }
    return openSandboxSession({
        projectRoot: options.projectRoot,
        id,
        gatewayPort: options.gatewayPort,
        ...(options.extraClosedPorts ? { extraClosedPorts: options.extraClosedPorts } : {}),
        signal: options.signal,
        resume,
        keepVmAlive: true,
        prepareImage: true,
        network: options.network ?? "bridge",
        emit: options.emit,
    });
}
/**
 * The project's sandbox copy on disk, open or not: the active copy, else the parked one. `undefined`
 * when there is no copy (nothing to lose on a reset).
 */
export async function existingSandboxCopy(projectRoot) {
    const paths = workspacePaths(sandboxIdForProject(projectRoot));
    for (const candidate of [paths.workspace, paths.parkedWorkspace]) {
        if ((await lstatIfPresent(candidate))?.isDirectory())
            return candidate;
    }
    return undefined;
}
/**
 * Deletes the project's sandbox copy and state. RF-5: it takes the copy's open lock first, so a copy
 * another session (another process, or one still open in this process) has open is never deleted.
 */
export async function resetProjectSandbox(projectRoot) {
    const claim = await claimSandbox(projectRoot);
    if ("inUse" in claim)
        return { ok: false, inUse: claim.inUse };
    try {
        const paths = workspacePaths(sandboxIdForProject(projectRoot));
        await rm(paths.activeDir, { recursive: true, force: true }).catch(() => undefined);
        await rm(paths.stateDir, { recursive: true, force: true }).catch(() => undefined);
    }
    finally {
        await claim.release();
    }
    return { ok: true };
}
export async function sandboxVmStatus() {
    const colimaHome = path.join(freevibeHome(), "colima");
    const info = await lstatIfPresent(colimaHome);
    if (!info || !info.isDirectory()) {
        return { colimaHome, status: "not-initialized", workRoot: freevibeWorkRoot() };
    }
    const spawner = createHostSpawner({ projectRoots: [freevibeHome()] });
    const colima = createColima(spawner);
    const res = await colima.status().catch(() => undefined);
    return {
        colimaHome,
        status: res?.ok ? res.value : "unavailable",
        workRoot: freevibeWorkRoot(),
    };
}
export async function stopPersistentSandboxVm() {
    const spawner = createHostSpawner({ projectRoots: [homedir()] });
    const colima = createColima(spawner);
    const res = await colima.stop();
    return res.ok;
}
