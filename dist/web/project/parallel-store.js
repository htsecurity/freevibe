/** A private sidecar, never visible to file tools. It contains hashes and relative names,
 * not source bytes, credentials, conversation text or caller-provided absolute paths. */
import { createHash, randomBytes } from "node:crypto";
import { mkdir, opendir, rm, rmdir, unlink } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { canonicalPath, isInsideRoot, projectRoot } from "../../agent/fs/confine.js";
import { lstatIfPresent, safeReadFile, safeWriteFile } from "../../agent/sandbox/workspace/safe-fs.js";
import { inspectFolder } from "../../app/trust.js";
import { freevibeHome } from "../../lib/paths.js";
import { withFileLock } from "../../lib/process-lock.js";
import { parallelFolder, isParallelRoot } from "./parallel-guard.js";
import { check, fillCopy, folderId, MAX_FILES, permittedName, scanTexts, textAt } from "./parallel-files.js";
const PID = /^[0-9a-f]{16}$/u;
const record = z.strictObject({
    version: z.literal(1),
    parentPid: z.string().regex(PID),
    parentId: z.string().regex(/^[0-9:-]{3,88}$/u),
    copyId: z.string().regex(/^[0-9:-]{3,88}$/u),
    group: z.string().regex(/^[0-9a-f]{24}$/u),
    index: z.number().int().min(1).max(3),
    createdAt: z.number().int().nonnegative(),
    skipped: z.number().int().nonnegative(),
    // The comparison base grows when a new file is accepted. Keep the starting count immutable.
    initialFiles: z.number().int().nonnegative().max(MAX_FILES).optional(),
    files: z.array(z.strictObject({
        path: z.string().refine(name => permittedName(name)), hash: z.string().regex(/^[0-9a-f]{64}$/u),
    })).max(MAX_FILES * 2),
});
/** Same canonical ID as live-project.pidOf. This store has no dependency on the web gateway. */
const id = (root) => createHash("sha256").update(root).digest("hex").slice(0, 16);
const directory = (store, group, index) => path.join(store, "Freevibe-" + "ABC"[index - 1] + "-" + group);
const metadata = () => path.join(freevibeHome(), "parallel");
const MAX_COPIES = 48;
const MAX_MANIFEST = 1024 * 1024;
const name = (pid) => {
    check(PID.test(pid));
    return pid + ".json";
};
export function describeCopy({ pid, manifest }) {
    const { parentPid, group, index, createdAt, files, skipped } = manifest;
    return { pid, parentPid, group, index, createdAt, files: manifest.initialFiles ?? files.length, skipped,
        ...(manifest.initialFiles === undefined ? { unknownInitialCount: true } : {}) };
}
async function privateDir(location, create) {
    const dir = path.join(await projectRoot(path.dirname(location)), path.basename(location));
    if (create && !await lstatIfPresent(dir))
        await mkdir(dir, { mode: 0o700 }).catch((error) => {
            if (error.code !== "EEXIST")
                throw error;
        });
    await folderId(dir, true);
    return dir;
}
async function layout(create = false) {
    await privateDir(freevibeHome(), false);
    return { state: await privateDir(metadata(), create), store: await privateDir(parallelFolder(), create) };
}
/** A file in the project or a web parameter cannot redirect a copy to an arbitrary folder. */
export async function readCopy(pid, live) {
    const { state, store } = await layout();
    const bytes = await safeReadFile(state, name(pid), { quiescent: live, maxBytes: MAX_MANIFEST });
    const manifest = record.parse(JSON.parse(bytes.toString("utf8")));
    const root = directory(store, manifest.group, manifest.index);
    check(id(root) === pid && await folderId(root, true) === manifest.copyId, "missing");
    return { pid, root, manifest };
}
export async function knownCopies(live) {
    if (!await lstatIfPresent(metadata()))
        return [];
    const { state } = await layout();
    const found = [];
    let seen = 0;
    for await (const item of await opendir(state)) {
        check(++seen <= 256, "full");
        if (!item.isFile() || !/^[0-9a-f]{16}\.json$/u.test(item.name))
            continue;
        check(live(), "busy");
        const copy = await readCopy(item.name.slice(0, 16), live).catch(() => undefined);
        if (copy)
            found.push(copy);
    }
    return found.sort((a, b) => b.manifest.createdAt - a.manifest.createdAt || a.manifest.index - b.manifest.index);
}
async function saveCopy({ pid, manifest }, live) {
    const { state } = await layout();
    const text = JSON.stringify(record.parse(manifest));
    check(Buffer.byteLength(text) <= MAX_MANIFEST, "large");
    await safeWriteFile(state, name(pid), text, { quiescent: live, mode: 0o600 });
}
/** The accepted version becomes THIS copy's base. Its siblings retain the original hashes. */
export async function acknowledge(copy, rel, hash) {
    const files = copy.manifest.files.filter(item => item.path !== rel);
    files.push({ path: rel, hash });
    await saveCopy({ ...copy, manifest: { ...copy.manifest, files } }, () => true);
}
export async function serialized(parentPid, run) {
    check(PID.test(parentPid));
    const { state } = await layout();
    return withFileLock(path.join(state, parentPid + ".apply"), run, { timeoutMs: 2000 });
}
export async function makeCopies(parent, count, access) {
    check((count === 2 || count === 3) && access.live(), "busy");
    const source = await inspectFolder(parent, true);
    check(source.kind === "normal" && source.root === parent && !isParallelRoot(parent));
    const target = await canonicalPath(parallelFolder());
    check(!isInsideRoot(parent, target) && !isInsideRoot(target, parent));
    const parentId = await folderId(parent);
    const { state, store } = await layout(true);
    check(!isInsideRoot(parent, store) && !isInsideRoot(store, parent));
    return withFileLock(path.join(state, "prepare"), async () => {
        check((await knownCopies(access.live)).length + count <= MAX_COPIES, "full");
        const snapshot = await scanTexts(parent, access);
        const files = Array.from(snapshot.files, ([file, item]) => ({ path: file, hash: item.hash }));
        const group = randomBytes(12).toString("hex");
        const createdAt = Date.now();
        const copies = [];
        const staging = [];
        try {
            for (let index = 1; index <= count; index++) {
                check(access.live(), "busy");
                const root = directory(store, group, index);
                const pid = id(root);
                check(!await lstatIfPresent(path.join(state, name(pid))));
                await mkdir(root, { mode: 0o700 });
                staging.push(root);
                const copyId = await folderId(root, true);
                const inspected = await inspectFolder(root);
                check(inspected.kind === "normal" && inspected.root === root && !inspected.subfolder);
                await fillCopy(root, snapshot.files, access.live);
                check(await folderId(root, true) === copyId);
                copies.push({ root, pid, manifest: {
                        parentPid: id(parent), parentId, copyId, version: 1, group, index, createdAt, files, initialFiles: files.length, skipped: snapshot.skipped,
                    } });
            }
            check(await folderId(parent) === parentId, "conflict");
            for (const copy of copies)
                await saveCopy(copy, access.live);
            return copies;
        }
        catch (error) {
            // Only our unpublished, freshly created staging folders can be rolled back here.
            if (await folderId(store, true).catch(() => undefined)) {
                for (const dir of staging)
                    await rm(dir, { force: true, recursive: true }).catch(() => undefined);
            }
            for (const copy of copies)
                await rm(path.join(state, name(copy.pid)), { force: true }).catch(() => undefined);
            throw error;
        }
    }, { timeoutMs: 2000 });
}
/** Only an unchanged, closed copy is eligible. No recursive deletion of agent-controlled paths.
 * A new, hidden or linked entry causes refusal. Session files are never removed. */
export async function removeCleanCopy(copy, access) {
    const { state } = await layout();
    const { root, manifest } = copy;
    const snapshot = await scanTexts(root, access);
    check(!snapshot.skipped && snapshot.files.size === manifest.files.length &&
        manifest.files.every(f => snapshot.files.get(f.path)?.hash === f.hash), "conflict");
    const dirs = new Set();
    for (const file of manifest.files) {
        for (let d = path.posix.dirname(file.path); d !== "."; d = path.posix.dirname(d))
            dirs.add(d);
    }
    check(snapshot.dirs.size === dirs.size && [...dirs].every(dir => snapshot.dirs.has(dir)), "conflict");
    for (const file of manifest.files) {
        check(access.live() && await folderId(root, true) === manifest.copyId, "busy");
        check((await textAt(root, file.path, access))?.hash === file.hash, "conflict");
        await unlink(path.join(root, file.path));
    }
    for (const dir of [...dirs].sort((a, b) => b.length - a.length)) {
        const absolute = path.join(root, dir);
        await folderId(absolute);
        await rmdir(absolute);
    }
    check(access.live() && await folderId(root, true) === manifest.copyId, "busy");
    await rmdir(root);
    await unlink(path.join(state, name(copy.pid)));
}
