import { randomBytes } from "node:crypto";
import { lstat, open, readFile, unlink } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { isNotFound } from "../../lib/fsx.js";
import { freevibePaths } from "../../lib/paths.js";
const slotSchema = z.object({ pid: z.number().int().positive(), started: z.string().min(1), token: z.string().regex(/^[0-9a-f]{24}$/) });
const PARTIAL_LOCK_MAX_MS = 60_000;
async function existingOwner(file) {
    const info = await lstat(file);
    if (!info.isFile() || info.nlink !== 1 || info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0 || info.size > 2_048) {
        throw new Error("Unsafe VM command lock.");
    }
    let owner;
    try {
        owner = slotSchema.safeParse(JSON.parse(await readFile(file, "utf8"))).data;
    }
    catch {
        owner = undefined;
    }
    return { owner, stamp: info.mtimeMs };
}
export async function acquireCommandSlot(signal, processStartedAt, queued) {
    const file = join(freevibePaths().sandboxes, "vm-command.lock");
    const started = await processStartedAt(process.pid);
    if (!started)
        throw new Error("Could not identify the Freevibe process.");
    const own = { pid: process.pid, started, token: randomBytes(12).toString("hex") };
    let waited = false;
    while (!signal.aborted) {
        try {
            const handle = await open(file, "wx", 0o600);
            try {
                await handle.writeFile(JSON.stringify(own));
            }
            catch (error) {
                await unlink(file);
                throw error;
            }
            finally {
                await handle.close();
            }
            return async () => {
                const current = await existingOwner(file).catch((error) => {
                    if (isNotFound(error))
                        return undefined;
                    throw error;
                });
                if (current?.owner?.token === own.token)
                    await unlink(file);
            };
        }
        catch (error) {
            if (!(error && typeof error === "object" && "code" in error && error.code === "EEXIST"))
                throw error;
        }
        if (!waited) {
            waited = true;
            queued?.();
        }
        const current = await existingOwner(file).catch((error) => {
            if (isNotFound(error))
                return undefined;
            throw error;
        });
        if (current) {
            const stale = current.owner
                ? (await processStartedAt(current.owner.pid)) !== current.owner.started
                : Date.now() - current.stamp > PARTIAL_LOCK_MAX_MS;
            if (stale)
                await removeStale(file, current);
        }
        await delay(150, undefined, { signal }).catch(() => undefined);
    }
    return undefined;
}
async function removeStale(file, previous) {
    const reclaim = `${file}.reclaim`;
    const keeper = await open(reclaim, "wx", 0o600).catch(() => undefined);
    if (!keeper)
        return;
    try {
        const current = await existingOwner(file).catch((error) => {
            if (isNotFound(error))
                return undefined;
            throw error;
        });
        if (current?.stamp !== previous.stamp || current.owner?.token !== previous.owner?.token)
            return;
        await unlink(file);
    }
    finally {
        await keeper.close();
        await unlink(reclaim);
    }
}
