import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { join } from "node:path";
import { LoopbackTakenError } from "../gateway/bind.js";
import { writeFileAtomic } from "../lib/fsx.js";
const safe = (v) => typeof v === "number" && Number.isInteger(v) && v >= 1024 && v <= 65535;
const regular = (s) => s.isFile() && s.nlink === 1 && s.size > 0 && s.size < 128;
// The hint is profile-local. Never read a browser database, project, secret or another application's socket.
async function previous(path) {
    try {
        if (!regular(await lstat(path)))
            return null;
        const h = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
        try {
            if (!regular(await h.stat()))
                return null;
            const data = Buffer.alloc(128);
            const { bytesRead } = await h.read(data);
            const value = JSON.parse(data.toString("utf8", 0, bytesRead));
            if (!value || typeof value !== "object" || !("requested" in value) || !("primary" in value))
                return null;
            const { requested, primary } = value, spare = "spare" in value ? value.spare : undefined;
            if (!safe(requested) || !safe(primary) || spare !== undefined && !safe(spare))
                return null;
            return { requested, primary, ...(spare ? { spare } : {}) };
        }
        finally {
            await h.close();
        }
    }
    catch (error) {
        return error.code === "ENOENT" ? undefined : null;
    }
}
/** Electron keeps display choices and quick chats by origin. If another copy
 * already owns the configured port, remember our own alternative on restart.
 * A preferred port is always acquired by binding, never by trusting a listener.
 * An explicit port change supersedes the hint. A busy saved port is not erased. */
export async function desktopBind(home, requested, start) {
    const path = home ? join(home, "desktop-port.json") : undefined;
    const old = path ? await previous(path) : undefined;
    const prefs = old?.requested === requested ? old : undefined;
    const first = prefs?.primary ?? requested;
    for (const port of new Set([first, prefs?.spare, 0])) {
        if (port === undefined)
            continue;
        let live;
        try {
            live = await start(port);
        }
        catch (e) {
            if (port && e instanceof LoopbackTakenError)
                continue;
            throw e;
        }
        if (path && old !== null && safe(live.port) && (!prefs || port === 0 && !prefs.spare)) {
            const hint = prefs ? { ...prefs, spare: live.port } : { requested, primary: live.port };
            await writeFileAtomic(path, JSON.stringify(hint) + "\n", 0o600).catch(() => undefined);
        }
        return live;
    }
    throw new Error("Could not start the private desktop gateway");
}
