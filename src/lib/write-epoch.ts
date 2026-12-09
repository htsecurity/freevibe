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
import { withFileLock, type StartedAt } from "./process-lock.js";
import { canonicalRoot, isRelatedRoot, readPrivateFile, relatedHolders, rootKey, type PresenceClient, type PresenceMarker } from "./project-presence.js";

const WRITES_FILE = "writes.json";
const ROOT_DIR = /^[0-9a-f]{64}$/;

const epochSchema = z.object({
  root: z.string().min(1).max(4_096),
  epoch: z.number().int().nonnegative(),
  writerId: z.string().regex(/^[0-9a-f]{16}$/),
  client: z.enum(["tui", "headless", "web"]),
  at: z.number(),
}).strict();

type EpochRecord = z.infer<typeof epochSchema>;

/** The epochs of every related root at one moment, by root key, plus this agent's own bumps so far. */
export interface EpochSnapshot {
  readonly epochs: Readonly<Record<string, number>>;
  readonly ownBumps: number;
}

export interface SharedWrites {
  /** Records one write by this agent on its root. Never rejects. */
  bump(): Promise<void>;
  snapshot(): Promise<EpochSnapshot>;
  /** True when another agent advanced the epoch of a related root since `snapshot` (a new epoch file counts). */
  advancedSince(snapshot: EpochSnapshot): Promise<boolean>;
  /** advancedSince and the snapshot it compared against, from one read (the tracker's single look, F4). */
  observe(base: EpochSnapshot): Promise<{ readonly advanced: boolean; readonly snapshot: EpochSnapshot }>;
  /** Live markers of other agents on a related root (compared by agent id, never by pid). */
  otherAgents(): Promise<readonly PresenceMarker[]>;
}

export interface SharedWritesOptions {
  readonly onError?: (error: unknown) => void;
  readonly clock?: () => number;
  readonly startedAt?: StartedAt;
}

async function readEpoch(file: string, key: string): Promise<EpochRecord | undefined> {
  const text = await readPrivateFile(file);
  if (text === undefined) return undefined;
  try {
    const record = epochSchema.safeParse(JSON.parse(text)).data;
    return record && rootKey(record.root) === key ? record : undefined;
  } catch {
    return undefined;
  }
}

async function relatedEpochs(root: string): Promise<Record<string, number>> {
  const locks = freevibePaths().locks;
  const names = await readdir(locks).catch((): string[] => []);
  const epochs: Record<string, number> = {};
  for (const key of names.filter((name) => ROOT_DIR.test(name))) {
    const record = await readEpoch(path.join(locks, key, WRITES_FILE), key);
    if (record && isRelatedRoot(record.root, root)) epochs[key] = record.epoch;
  }
  return epochs;
}

/** The write epoch of `root` (its real path) as seen by the agent `agentId`. */
export function sharedWrites(root: string, agentId: string, client: PresenceClient, options: SharedWritesOptions = {}): SharedWrites {
  const clock = options.clock ?? Date.now;
  const real = canonicalRoot(root);
  let ownBumps = 0;

  const bumpOnce = async (): Promise<void> => {
    const canonical = await real;
    const key = rootKey(canonical);
    const dir = path.join(freevibePaths().locks, key);
    await ensureDir(freevibePaths().locks, 0o700);
    await ensureDir(dir, 0o700);
    const file = path.join(dir, WRITES_FILE);
    await withFileLock(file, async () => {
      const epoch = ((await readEpoch(file, key))?.epoch ?? 0) + 1;
      const record: EpochRecord = { root: canonical, epoch, writerId: agentId, client, at: clock() };
      await writeFileAtomic(file, `${JSON.stringify(record)}\n`, 0o600);
    });
    ownBumps += 1;
  };

  const observe = async (base: EpochSnapshot): Promise<{ readonly advanced: boolean; readonly snapshot: EpochSnapshot }> => {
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
    bump: () => bumpOnce().catch((error: unknown) => {
      options.onError?.(error);
    }),
    snapshot: async () => ({ epochs: await relatedEpochs(await real), ownBumps }),
    advancedSince: async (snapshot) => (await observe(snapshot)).advanced,
    observe,
    otherAgents: async () => relatedHolders(await real, { excludeAgentId: agentId, ...(options.startedAt ? { startedAt: options.startedAt } : {}) }),
  };
}
