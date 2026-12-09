/** How long the hold waits for a command that is finishing before it refuses. */
export const QUIET_WAIT_MS = 2_000;
export async function holdQuiet(parts, work) {
    const release = await parts.lock.acquire(AbortSignal.timeout(parts.waitMs));
    if (!release)
        return { ok: false };
    try {
        if (!parts.idle())
            return { ok: false };
        if (!(await parts.noContainers().catch(() => false)) || !parts.idle())
            return { ok: false };
        return { ok: true, value: await work() };
    }
    finally {
        release();
    }
}
