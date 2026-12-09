/**
 * The cross-process write epoch (web spec §1.4 "Other processes' writes", F4). Every ChangeTracker
 * `note()` bumps `~/.freevibe/locks/<sha256(root)>/writes.json` `{root, epoch, writerId, client, at}`
 * under withFileLock (S3 wires the tracker; core stays pure and gets this as `shared: SharedWrites`). A
 * snapshot holds the epochs of every related root (the same folder, an ancestor or a descendant), so a
 * later `advancedSince` tells whether another agent wrote there since. A bump never rejects: a failure
 * goes to `onError` and the local note still counts.
 */
import { readdir } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { ensureDir, writeFileAtomic } from "./fsx.js";
import { freevibePaths } from "./paths.js";
import { withFileLock } from "./process-lock.js";
import { canonicalRoot, isRelatedRoot, readPrivateFile, relatedHolders, rootKey } from "./project-presence.js";
const WRITES_FILE = "writes.json";
const ROOT_DIR = /^[0-9a-f]{64}$/;
const epochSchema = z.object({
    root: z.string().min(1).max(4_096),
    epoch: z.number().int().nonnegative(),
    writerId: z.string().regex(/^[0-9a-f]{16}$/),
    client: z.enum(["tui", "headless", "web"]),
    at: z.number(),
}).strict();
async function readEpoch(file, key) {
    const text = await readPrivateFile(file);
    if (text === undefined)
        return undefined;
    try {
        const record = epochSchema.safeParse(JSON.parse(text)).data;
        return record && rootKey(record.root) === key ? record : undefined;
    }
    catch {
        return undefined;
    }
}
async function relatedEpochs(root) {
    const locks = freevibePaths().locks;
    const names = await readdir(locks).catch(() => []);
    const epochs = {};
    for (const key of names.filter((name) => ROOT_DIR.test(name))) {
        const record = await readEpoch(path.join(locks, key, WRITES_FILE), key);
        if (record && isRelatedRoot(record.root, root))
            epochs[key] = record.epoch;
    }
    return epochs;
}
/** The write epoch of `root` (its real path) as seen by the agent `agentId`. */
export function sharedWrites(root, agentId, client, options = {}) {
    const clock = options.clock ?? Date.now;
    const real = canonicalRoot(root);
    let ownBumps = 0;
    const bumpOnce = async () => {
        const canonical = await real;
        const key = rootKey(canonical);
        const dir = path.join(freevibePaths().locks, key);
        await ensureDir(freevibePaths().locks, 0o700);
        await ensureDir(dir, 0o700);
        const file = path.join(dir, WRITES_FILE);
        await withFileLock(file, async () => {
            const epoch = ((await readEpoch(file, key))?.epoch ?? 0) + 1;
            const record = { root: canonical, epoch, writerId: agentId, client, at: clock() };
            await writeFileAtomic(file, `${JSON.stringify(record)}\n`, 0o600);
        });
        ownBumps += 1;
    };
    const observe = async (base) => {
        const canonical = await real;
        const ownKey = rootKey(canonical);
        const bumps = ownBumps;
        const now = await relatedEpochs(canonical);
        const advanced = Object.entries(now).some(([key, epoch]) => {
            const mine = key === ownKey ? bumps - base.ownBumps : 0;
            return epoch - (base.epochs[key] ?? 0) - mine > 0;
        });
        return { advanced, snapshot: { epochs: now, ownBumps: bumps } };
    };
    return {
        bump: () => bumpOnce().catch((error) => {
            options.onError?.(error);
        }),
        snapshot: async () => ({ epochs: await relatedEpochs(await real), ownBumps }),
        advancedSince: async (snapshot) => (await observe(snapshot)).advanced,
        observe,
        otherAgents: async () => relatedHolders(await real, { excludeAgentId: agentId, ...(options.startedAt ? { startedAt: options.startedAt } : {}) }),
    };
}
