import { constants } from "node:fs";
import { lstat, open, opendir, realpath } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { redactWith } from "../agent/fs/secret-set.js";
const MAX_ENTRIES = 48;
const MAX_BYTES = 4096;
const invalid = (s) => !s || s.trim() !== s || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\uFFFD]/u.test(s);
async function directory(path) {
    try {
        return (await lstat(path)).isDirectory() && await realpath(path) === path;
    }
    catch {
        return false;
    }
}
/** Only Git's single-line metadata records. No config, hooks, status, index, shell or project files. */
async function field(path) {
    try {
        const stat = await lstat(path);
        if (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_BYTES || await realpath(path) !== path)
            return;
        const fd = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
        try {
            const current = await fd.stat();
            if (!current.isFile() || current.ino !== stat.ino || current.dev !== stat.dev || current.nlink !== 1 ||
                current.size !== stat.size || await realpath(path) !== path)
                return;
            const buffer = Buffer.alloc(MAX_BYTES + 1);
            const n = (await fd.read(buffer, 0, buffer.length, 0)).bytesRead;
            if (n !== current.size)
                return;
            const value = new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, n)).replace(/\r?\n$/u, "");
            return invalid(value) ? undefined : value;
        }
        finally {
            await fd.close();
        }
    }
    catch {
        return;
    }
}
async function pointer(root) {
    const ref = await field(join(root, ".git"));
    if (ref?.startsWith("gitdir: ") && !invalid(ref.slice(8)))
        return resolve(root, ref.slice(8));
    return;
}
/** The main checkout must agree with the linked one in BOTH directions. */
async function linkedRoot(admin, common) {
    if (dirname(admin) !== join(common, "worktrees") || !await directory(admin))
        return;
    const dir = await field(join(admin, "commondir"));
    if (!dir || resolve(admin, dir) !== common)
        return;
    const file = await field(join(admin, "gitdir"));
    if (!file || basename(file) !== ".git")
        return;
    const target = dirname(resolve(admin, file));
    if (target === dirname(target) || !await directory(target) || await pointer(target) !== admin)
        return;
    return target;
}
/** Explicit, read-only discovery for a trusted checkout. Revalidate each entry before showing its path. */
export async function linkedFolders(root, redact) {
    const folders = [];
    const empty = { folders: [], partial: false };
    let partial = false;
    const safe = (s) => !invalid(s) && s.length <= MAX_BYTES && redactWith(redact(s), []) === s;
    const add = async (path, admin) => {
        const head = await field(join(admin, "HEAD"));
        const detached = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/iu.test(head ?? "");
        const branch = detached ? head?.slice(0, 10) : /^ref: refs\/heads\/([^\s]+)$/u.exec(head ?? "")?.[1];
        if (!branch || !safe(branch) || !safe(path) || path === dirname(path)) {
            partial = true;
            return;
        }
        folders.push({ path, branch, detached, current: path === root });
    };
    if (!safe(root) || !await directory(root))
        return empty;
    const dot = join(root, ".git");
    const isMain = await directory(dot);
    const admin = isMain ? dot : await pointer(root);
    if (!admin)
        return empty;
    const common = isMain ? dot : dirname(dirname(admin));
    if (basename(common) !== ".git" || !await directory(common))
        return empty;
    if (!isMain && await linkedRoot(admin, common) !== root)
        return empty;
    await add(root, admin);
    if (!folders.length)
        return empty;
    if (!isMain)
        await add(dirname(common), common);
    const parents = join(common, "worktrees");
    if (await directory(parents)) {
        let count = 0;
        try {
            for await (const entry of await opendir(parents)) {
                if (++count > MAX_ENTRIES) {
                    partial = true;
                    break;
                }
                const path = join(parents, entry.name);
                if (path === admin)
                    continue;
                if (!entry.isDirectory() || invalid(entry.name)) {
                    partial = true;
                    continue;
                }
                const linked = await linkedRoot(path, common);
                if (!linked) {
                    partial = true;
                    continue;
                }
                await add(linked, path);
            }
        }
        catch {
            partial = true;
        }
    }
    folders.sort((a, b) => Number(b.current) - Number(a.current) || a.branch.localeCompare(b.branch) || a.path.localeCompare(b.path));
    return { folders, partial };
}
