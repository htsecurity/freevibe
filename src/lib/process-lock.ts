/**
 * Cross-process locks on the local disk (web spec §1.2, §10.1), generalised from the sandbox's
 * `acquireCommandSlot`: a lock is a file created with O_EXCL that holds `{pid, started, token, instance}`.
 * A holder is live while its pid runs with the same start time, so a crashed holder (pid gone) or a
 * reused pid (another start time) is stale and its file is reclaimed. This process recognises its own
 * records by a random per-process `instance`, never by reading its own start time, so a machine where
 * the start time cannot be read (no `ps`, busybox `ps`, a busy machine) still works: its records carry
 * UNKNOWN_START and count as live while their pid runs. A lock file that is not a small, singly linked
 * regular file owned by this user with mode 0600 is refused, never read or removed.
 *
 * `withFileLock(path, fn)` serialises a read-modify-write of `path` across processes (app.json,
 * config.json, keys.env). It is not reentrant: never nest two calls on the same path.
 */
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { constants, type Stats } from "node:fs";
import { mkdir, open, readFile, unlink } from "node:fs/promises";
import { dirname } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";

/** A process's start time as an opaque string, `undefined` when the pid does not run. */
export type StartedAt = (pid: number) => Promise<string | undefined>;

/** `started` of a process that could not read its own start time: live while its pid runs. */
export const UNKNOWN_START = "unknown";
const INSTANCE = /^[0-9a-f]{24}$/;
/** This process's random identity: its own records are recognised by it, never by reading its start time. */
const OWN_INSTANCE = randomBytes(12).toString("hex");

const metaValue = z.union([z.string().max(4_096), z.number(), z.boolean()]);
const lockRecordSchema = z.object({
  pid: z.number().int().positive(),
  started: z.string().min(1).max(200),
  token: z.string().regex(/^[0-9a-f]{24}$/),
  instance: z.string().regex(INSTANCE).optional(),
  meta: z.record(z.string(), metaValue).optional(),
});

export type LockRecord = z.infer<typeof lockRecordSchema>;
export type LockMeta = Readonly<Record<string, string | number | boolean>>;

export interface ProcessLock {
  readonly file: string;
  readonly token: string;
  /** Removes the lock file if it is still this lock's (never another holder's). */
  release(): Promise<void>;
}

export type AcquireResult =
  | { readonly ok: true; readonly lock: ProcessLock }
  /** `holder` is undefined while another process is still writing its record. */
  | { readonly ok: false; readonly holder: LockRecord | undefined };

export interface LockOptions {
  /** Test seam: how start times are read (default: /proc on Linux, else `ps`; see processStartedAt). */
  readonly startedAt?: StartedAt;
}

export interface FileLockOptions extends LockOptions {
  readonly timeoutMs?: number;
  readonly pollMs?: number;
}

export class UnsafeLockFileError extends Error {
  constructor(file: string) {
    super(`Unsafe lock file: ${file}`);
    this.name = "UnsafeLockFileError";
  }
}

const LOCK_FILE_MODE = 0o600;
const LOCK_MAX_BYTES = 8_192;
/** A record still empty after this long belongs to a writer that crashed between create and write. */
const PARTIAL_RECORD_MAX_MS = 10_000;
const FILE_LOCK_TIMEOUT_MS = 15_000;
const FILE_LOCK_POLL_MS = 20;
const PS_TIMEOUT_MS = 3_000;
const ACQUIRE_ATTEMPTS = 3;

const codeOf = (error: unknown): unknown => (error && typeof error === "object" && "code" in error ? error.code : undefined);

function pidRuns(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return codeOf(error) === "EPERM";
  }
}

function psStartTime(pid: number): Promise<string | undefined> {
  return new Promise((resolve) => {
    // A fixed PATH, locale and zone, so every process prints the same text for the same start.
    const env = { PATH: "/bin:/usr/bin", LC_ALL: "C", TZ: "UTC" };
    execFile("ps", ["-o", "lstart=", "-p", String(pid)], { env, timeout: PS_TIMEOUT_MS }, (error, stdout) => {
      const text = error ? "" : stdout.replace(/\s+/g, " ").trim();
      resolve(text.length > 0 ? text : undefined);
    });
  });
}

/** Field 3 onwards of /proc/<pid>/stat start after the last `)` (the command name may hold spaces and parens). */
const PROC_STARTTIME_INDEX = 22 - 3;

/** The start time in /proc/<pid>/stat (field 22, clock ticks since boot) with the boot id, `undefined` when malformed. */
export function linuxStartTime(stat: string, bootId: string): string | undefined {
  const close = stat.lastIndexOf(")");
  if (close < 0) return undefined;
  const ticks = stat.slice(close + 1).trim().split(/\s+/)[PROC_STARTTIME_INDEX];
  return ticks !== undefined && /^\d+$/.test(ticks) ? `linux:${bootId}:${ticks}` : undefined;
}

let bootId: Promise<string> | undefined;

async function linuxProcStart(pid: number): Promise<string | undefined> {
  bootId ??= readFile("/proc/sys/kernel/random/boot_id", "utf8").then((text) => text.trim() || "boot", () => "boot");
  const stat = await readFile(`/proc/${pid}/stat`, "utf8").catch(() => undefined);
  return stat === undefined ? undefined : linuxStartTime(stat, await bootId);
}

/**
 * The default StartedAt. Linux reads /proc (no `ps` needed: Debian slim and Alpine ship none or busybox's);
 * other POSIX systems use `ps -o lstart=`. Windows has no `ps`: a running pid reads as "running", so pid
 * reuse is not detected there (documented residual; macOS is the release target). Throws when the pid
 * runs but its start time cannot be read: the caller must not take that as "gone".
 */
export async function processStartedAt(pid: number): Promise<string | undefined> {
  if (!Number.isSafeInteger(pid) || pid <= 0) return undefined;
  if (process.platform === "win32") return pidRuns(pid) ? "running" : undefined;
  if (!pidRuns(pid)) return undefined;
  const read = process.platform === "linux" ? linuxProcStart : psStartTime;
  const started = (await read(pid)) ?? (await read(pid));
  if (started !== undefined || !pidRuns(pid)) return started;
  throw new Error(`Could not read the start time of process ${pid}.`);
}

let ownStart: Promise<string> | undefined;

async function readOwnStart(startedAt: StartedAt): Promise<string | undefined> {
  try {
    return await startedAt(process.pid);
  } catch {
    return undefined;
  }
}

/**
 * This process's start time for its own records, UNKNOWN_START when it cannot be read (never a throw).
 * With the default reader a value that was read is kept; an unknown one is tried again next time.
 */
export function ownStartedAt(startedAt: StartedAt = processStartedAt): Promise<string> {
  if (startedAt !== processStartedAt) return readOwnStart(startedAt).then((started) => started ?? UNKNOWN_START);
  const pending = ownStart ?? readOwnStart(startedAt).then((started) => {
    if (started === undefined) ownStart = undefined;
    return started ?? UNKNOWN_START;
  });
  ownStart = pending;
  return pending;
}

/** The per-process identity written beside `started` in every record this process owns. */
export function ownInstance(): string {
  return OWN_INSTANCE;
}

/** What a record says about the process that wrote it. */
export interface ProcessIdentity {
  readonly pid: number;
  readonly started: string;
  readonly instance?: string | undefined;
}

/**
 * Is the process that wrote `holder` still the one running? This process's own pid is judged by its
 * instance alone (no other live process can have this pid). An unknown start time is live while the pid
 * runs; a start time that cannot be read now counts as live, never as gone.
 */
export async function identityIsLive(holder: ProcessIdentity, startedAt: StartedAt = processStartedAt): Promise<boolean> {
  if (holder.pid === process.pid) return holder.instance === OWN_INSTANCE;
  if (holder.started === UNKNOWN_START) return pidRuns(holder.pid);
  try {
    return (await startedAt(holder.pid)) === holder.started;
  } catch {
    return true;
  }
}

interface Inspected {
  readonly holder: LockRecord | undefined;
  readonly stamp: number;
}

const READ_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

function unsafeInfo(info: Stats): boolean {
  const posixUnsafe = process.platform !== "win32" && (info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0);
  return !info.isFile() || info.nlink !== 1 || info.size > LOCK_MAX_BYTES || posixUnsafe;
}

/**
 * The lock file's record (undefined while partial), `undefined` when there is no file (or it was just
 * unlinked). Opened without following a link and checked on the open handle; throws when unsafe.
 */
/** Windows answers EPERM to opening a file another process is deleting: the lock is on its way out. */
const isPendingDelete = (error: unknown): boolean => process.platform === "win32" && codeOf(error) === "EPERM";

async function inspect(file: string): Promise<Inspected | undefined> {
  let handle;
  try {
    handle = await open(file, READ_FLAGS);
  } catch (error) {
    if (codeOf(error) === "ENOENT" || isPendingDelete(error)) return undefined;
    if (codeOf(error) === "ELOOP") throw new UnsafeLockFileError(file);
    throw error;
  }
  try {
    const info = await handle.stat();
    if (info.nlink === 0) return undefined;
    if (unsafeInfo(info)) throw new UnsafeLockFileError(file);
    let holder: LockRecord | undefined;
    try {
      holder = lockRecordSchema.safeParse(JSON.parse(await handle.readFile("utf8"))).data;
    } catch {
      holder = undefined;
    }
    return { holder, stamp: info.mtimeMs };
  } finally {
    await handle.close();
  }
}

async function isStale(found: Inspected, startedAt: StartedAt): Promise<boolean> {
  if (!found.holder) return Date.now() - found.stamp > PARTIAL_RECORD_MAX_MS;
  return !(await identityIsLive(found.holder, startedAt));
}

/** Unlinks `file` only if it still holds what `previous` saw (same stamp and token). */
async function unlinkIfUnchanged(file: string, previous: Inspected): Promise<void> {
  const current = await inspect(file);
  if (current?.stamp !== previous.stamp || current.holder?.token !== previous.holder?.token) return;
  await unlink(file);
}

/**
 * Takes `<lock>.reclaim`, the short lock that serialises reclaimers. It is a process-lock record itself, so
 * one left by a reclaimer that died (empty, or naming a process that is gone) is removed and taken, instead
 * of blocking every later reclaim. An unsafe reclaim file is left alone (no reclaim).
 */
async function takeReclaim(file: string, startedAt: StartedAt): Promise<ProcessLock | undefined> {
  const reclaim = `${file}.reclaim`;
  for (let attempt = 0; attempt < ACQUIRE_ATTEMPTS; attempt += 1) {
    const record = await ownRecord(startedAt, {});
    if (await createLock(reclaim, record)) return lockHandle(reclaim, record.token);
    const found = await inspect(reclaim).catch(() => undefined);
    if (!found) continue;
    if (!(await isStale(found, startedAt))) return undefined;
    await unlinkIfUnchanged(reclaim, found).catch(() => undefined);
  }
  return undefined;
}

/** Removes a stale lock file unless it changed since it was judged stale (the reclaim lock serialises reclaimers). */
async function removeStale(file: string, previous: Inspected, startedAt: StartedAt): Promise<void> {
  const keeper = await takeReclaim(file, startedAt);
  if (!keeper) return;
  try {
    await unlinkIfUnchanged(file, previous);
  } finally {
    await keeper.release();
  }
}

async function ownRecord(startedAt: StartedAt, meta: LockMeta): Promise<LockRecord> {
  return {
    pid: process.pid, started: await ownStartedAt(startedAt), token: randomBytes(12).toString("hex"), instance: OWN_INSTANCE,
    ...(Object.keys(meta).length > 0 ? { meta: { ...meta } } : {}),
  };
}

async function createLock(file: string, record: LockRecord): Promise<boolean> {
  let handle;
  try {
    handle = await open(file, "wx", LOCK_FILE_MODE);
  } catch (error) {
    if (codeOf(error) === "EEXIST" || isPendingDelete(error)) return false;
    throw error;
  }
  try {
    await handle.writeFile(JSON.stringify(record));
  } catch (error) {
    await handle.close();
    await unlink(file).catch(() => undefined);
    throw error;
  }
  await handle.close();
  return true;
}

function lockHandle(file: string, token: string): ProcessLock {
  let released = false;
  return {
    file,
    token,
    async release() {
      if (released) return;
      released = true;
      const current = await inspect(file).catch(() => undefined);
      if (current?.holder?.token === token) await unlink(file).catch(() => undefined);
    },
  };
}

/**
 * Tries once (reclaiming a stale holder first) to take the lock at `file`. Refuses with the live holder,
 * which may be this very process (a lock is never shared, even within one process).
 */
export async function acquireProcessLock(file: string, meta: LockMeta = {}, options: LockOptions = {}): Promise<AcquireResult> {
  const startedAt = options.startedAt ?? processStartedAt;
  const record = await ownRecord(startedAt, meta);
  let holder: LockRecord | undefined;
  for (let attempt = 0; attempt < ACQUIRE_ATTEMPTS; attempt += 1) {
    if (await createLock(file, record)) return { ok: true, lock: lockHandle(file, record.token) };
    const found = await inspect(file);
    if (!found) continue;
    holder = found.holder;
    if (!(await isStale(found, startedAt))) return { ok: false, holder };
    await removeStale(file, found, startedAt);
  }
  return { ok: false, holder };
}

/** The live holder of the lock at `file`, `undefined` when free or stale. Throws when the file is unsafe. */
export async function readLockHolder(file: string, options: LockOptions = {}): Promise<LockRecord | undefined> {
  const found = await inspect(file);
  if (!found?.holder) return undefined;
  return (await isStale(found, options.startedAt ?? processStartedAt)) ? undefined : found.holder;
}

/**
 * Runs `fn` while holding `<path>.lock`, waiting (bounded) for other holders, in this process or another.
 * Creates the folder of `path` (0700) when missing. Not reentrant.
 */
export async function withFileLock<T>(path: string, fn: () => Promise<T>, options: FileLockOptions = {}): Promise<T> {
  const file = `${path}.lock`;
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const deadline = Date.now() + (options.timeoutMs ?? FILE_LOCK_TIMEOUT_MS);
  for (;;) {
    const result = await acquireProcessLock(file, {}, options);
    if (result.ok) {
      try {
        return await fn();
      } finally {
        await result.lock.release();
      }
    }
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for the lock ${file}.`);
    await delay(options.pollMs ?? FILE_LOCK_POLL_MS);
  }
}
