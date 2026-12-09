/**
 * The session-writer lock (web spec RF-6, §10.1): one process writes a session file at a time, so the
 * web daemon and a TUI never append to (or resume) the same session at once. The lock is a process lock
 * (`src/lib/process-lock.ts`, stale when its pid is gone) shared by every writer of that session inside
 * this process: the TUI's /reanudar of the session it is already writing keeps working, and the lock
 * goes when the last of them releases it.
 */
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { acquireProcessLock } from "../lib/process-lock.js";
/** Lock files held by this process, by path, with how many writers share each. */
const held = new Map();
export function sessionLockFile(lockDir, id) {
    return join(lockDir, `${id}.lock`);
}
async function joinShared(lockDir, id, file) {
    for (;;) {
        const current = held.get(file);
        if (current?.closing) {
            await current.closing;
            continue;
        }
        if (current)
            return current;
        await mkdir(lockDir, { recursive: true, mode: 0o700 });
        if (held.has(file))
            continue;
        const fresh = { users: 0, taken: acquireProcessLock(file, { session: id }) };
        held.set(file, fresh);
        return fresh;
    }
}
function leave(file, shared, lock) {
    shared.users -= 1;
    if (shared.users > 0)
        return Promise.resolve();
    shared.closing = (lock ? lock.release() : Promise.resolve()).finally(() => {
        if (held.get(file) === shared)
            held.delete(file);
    });
    return shared.closing;
}
/** Takes (or shares, within this process) the writer lock of one session. */
export async function acquireSessionLock(lockDir, id) {
    const file = sessionLockFile(lockDir, id);
    const shared = await joinShared(lockDir, id, file);
    shared.users += 1;
    let taken;
    try {
        taken = await shared.taken;
    }
    catch (error) {
        await leave(file, shared, undefined);
        throw error;
    }
    if (!taken.ok) {
        await leave(file, shared, undefined);
        return { ok: false, holder: taken.holder };
    }
    const lock = taken.lock;
    let released = false;
    return {
        ok: true,
        release: async () => {
            if (released)
                return;
            released = true;
            await leave(file, shared, lock);
        },
    };
}
