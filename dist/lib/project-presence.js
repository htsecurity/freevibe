/**
 * Presence markers (web spec D11, §10.1, F4): every agent that works on a project folder (the TUI, `-p`,
 * each web LiveProject) keeps `~/.freevibe/locks/<sha256(root)>/<client>-<pid>-<agentId>.json` (0600,
 * folder 0700) while it runs. A marker stores its `root` and a random `agentId`, so related roots (the same
 * folder, an ancestor or a descendant) are matched and two agents in one process are told apart. A marker
 * is live while its pid runs with the same start time (this process's own by its instance, process-lock.ts);
 * stale ones are removed when read.
 *
 * The write epoch (`sharedWrites`, write-epoch.ts) and the tree fingerprint (tree-fingerprint.ts) sit
 * beside this module.
 */
import { createHash, randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { open, readdir, realpath, unlink } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { ensureDir, isNotFound, writeFileAtomic } from "./fsx.js";
import { freevibePaths } from "./paths.js";
import { identityIsLive, ownInstance, ownStartedAt, processStartedAt } from "./process-lock.js";
const clientSchema = z.enum(["tui", "headless", "web"]);
const AGENT_ID = /^[0-9a-f]{16}$/;
const ROOT_DIR = /^[0-9a-f]{64}$/;
const MARKER_FILE = /^(tui|headless|web)-\d+-[0-9a-f]{16}\.json$/;
const MARKER_MAX_BYTES = 8_192;
/** Markers are rewritten this often, so one deleted by hand comes back. */
export const PRESENCE_REFRESH_MS = 30_000;
const markerSchema = z.object({
    v: z.literal(1),
    pid: z.number().int().positive(),
    started: z.string().min(1).max(200),
    /** The writer's random per-process identity (process-lock.ts ownInstance). */
    instance: z.string().regex(/^[0-9a-f]{24}$/).optional(),
    agentId: z.string().regex(AGENT_ID),
    client: clientSchema,
    root: z.string().min(1).max(4_096),
    sandbox: z.boolean(),
    sessionId: z.string().max(200).optional(),
    /** The web panel's origin (web markers only), for the TUI's "also open in the web panel" line. */
    origin: z.string().max(200).optional(),
    since: z.number(),
    refreshed: z.number(),
}).strict();
/** sha256 of the (real) root: the name of its folder under ~/.freevibe/locks. */
export function rootKey(root) {
    return createHash("sha256").update(root, "utf8").digest("hex");
}
/** The real path of `root` when it exists, else the resolved path. */
export async function canonicalRoot(root) {
    return realpath(root).catch(() => path.resolve(root));
}
function comparable(p) {
    return process.platform === "win32" ? p.toLowerCase() : p;
}
function inside(parent, child) {
    const relative = path.relative(comparable(parent), comparable(child));
    return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}
/** The same folder, an ancestor or a descendant (on a path-separator boundary: /app is not related to /app2). */
export function isRelatedRoot(a, b) {
    return inside(a, b) || inside(b, a);
}
const codeOf = (error) => (error && typeof error === "object" && "code" in error ? error.code : undefined);
/** A safe marker or epoch file's text: regular, one link, this user's, 0600, small. `undefined` otherwise. */
export async function readPrivateFile(file, maxBytes = MARKER_MAX_BYTES) {
    const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)).catch(() => undefined);
    if (!handle)
        return undefined;
    try {
        const info = await handle.stat();
        const posixUnsafe = process.platform !== "win32" && (info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0);
        if (!info.isFile() || info.nlink !== 1 || info.size > maxBytes || posixUnsafe)
            return undefined;
        return await handle.readFile("utf8");
    }
    finally {
        await handle.close();
    }
}
async function readMarker(file, key) {
    const text = await readPrivateFile(file);
    if (text === undefined)
        return undefined;
    try {
        const marker = markerSchema.safeParse(JSON.parse(text)).data;
        return marker && rootKey(marker.root) === key ? marker : undefined;
    }
    catch {
        return undefined;
    }
}
async function namesIn(dir) {
    return readdir(dir).catch((error) => {
        if (isNotFound(error) || codeOf(error) === "ENOTDIR")
            return [];
        throw error;
    });
}
/** Every live marker under ~/.freevibe/locks; stale ones (pid gone or reused) are removed on the way. */
export async function liveMarkers(options = {}) {
    const startedAt = options.startedAt ?? processStartedAt;
    const locks = freevibePaths().locks;
    const found = [];
    for (const key of (await namesIn(locks)).filter((name) => ROOT_DIR.test(name))) {
        for (const name of (await namesIn(path.join(locks, key))).filter((entry) => MARKER_FILE.test(entry))) {
            const file = path.join(locks, key, name);
            const marker = await readMarker(file, key);
            if (!marker)
                continue;
            // Live unless its pid is gone or runs with another start time; an unreadable start time counts as live.
            if (await identityIsLive(marker, startedAt))
                found.push(marker);
            else
                await unlink(file).catch(() => undefined);
        }
    }
    return found;
}
/** Live markers of other agents on `root`, an ancestor or a descendant of it. */
export async function relatedHolders(root, options = {}) {
    const real = await canonicalRoot(root);
    return (await liveMarkers(options)).filter((marker) => marker.agentId !== options.excludeAgentId && isRelatedRoot(marker.root, real));
}
function markerFile(marker) {
    return path.join(freevibePaths().locks, rootKey(marker.root), `${marker.client}-${marker.pid}-${marker.agentId}.json`);
}
async function writeMarker(marker) {
    const locks = freevibePaths().locks;
    await ensureDir(locks, 0o700);
    await ensureDir(path.join(locks, rootKey(marker.root)), 0o700);
    await writeFileAtomic(markerFile(marker), `${JSON.stringify(marker)}\n`, 0o600);
}
/**
 * Writes this agent's marker for `root` (its real path) and keeps it fresh until `release()`. The refresh
 * timer never keeps the process alive. Throws only when the marker cannot be written at all.
 */
export async function markProject(root, client, options = {}) {
    const clock = options.clock ?? Date.now;
    const started = await ownStartedAt(options.startedAt ?? processStartedAt);
    const now = clock();
    let marker = {
        v: 1, pid: process.pid, started, instance: ownInstance(), agentId: randomBytes(8).toString("hex"), client, root: await canonicalRoot(root),
        sandbox: false, ...(options.origin ? { origin: options.origin } : {}), since: now, refreshed: now,
    };
    await writeMarker(marker);
    let released = false;
    let writing = Promise.resolve();
    const rewrite = (next) => {
        marker = next;
        writing = writing.then(() => (released ? undefined : writeMarker(next))).catch(() => undefined);
        return writing;
    };
    const timer = setInterval(() => { void rewrite({ ...marker, refreshed: clock() }); }, options.refreshMs ?? PRESENCE_REFRESH_MS);
    timer.unref();
    return {
        agentId: marker.agentId,
        root: marker.root,
        client,
        update: (patch) => rewrite({ ...marker, ...patch, refreshed: clock() }),
        async release() {
            if (released)
                return;
            released = true;
            clearInterval(timer);
            await writing;
            await unlink(markerFile(marker)).catch(() => undefined);
        },
    };
}
