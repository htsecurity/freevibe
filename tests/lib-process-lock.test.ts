/**
 * src/lib/process-lock.ts (web spec §1.2): O_EXCL lock files holding {pid, started, token}. Stale holders
 * (pid gone, pid reused with another start time, a partial record left by a crash) are reclaimed;
 * unsafe files (a link, a hard link, wider modes, oversize) are refused and never removed.
 */
import { spawn } from "node:child_process";
import { link, lstat, mkdtemp, readFile, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { acquireProcessLock, linuxStartTime, processStartedAt, readLockHolder, UNKNOWN_START, UnsafeLockFileError, withFileLock } from "../src/lib/process-lock.js";

const posixOnly = process.platform === "win32" ? it.skip : it;
const TOKEN = "0123456789abcdef01234567";

let dir: string;
let file: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "fv-process-lock-"));
  file = join(dir, "thing.lock");
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** The pid of a process that has exited (reaped), so nothing runs under it now. */
async function deadPid(): Promise<number> {
  const child = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
  const pid = child.pid ?? 0;
  await new Promise<void>((resolve) => child.on("exit", () => resolve()));
  return pid;
}

describe("acquireProcessLock", () => {
  it("takes a free lock, refuses a second taker with the live holder, and frees it on release", async () => {
    const first = await acquireProcessLock(file, { client: "tui" });
    expect(first.ok).toBe(true);
    const second = await acquireProcessLock(file);
    expect(second).toEqual({ ok: false, holder: expect.objectContaining({ pid: process.pid, meta: { client: "tui" } }) });
    if (process.platform !== "win32") expect(((await lstat(file)).mode & 0o777)).toBe(0o600); // Windows has no POSIX modes
    if (first.ok) await first.lock.release();
    await expect(lstat(file)).rejects.toThrow();
    const third = await acquireProcessLock(file);
    expect(third.ok).toBe(true);
  });

  it("reclaims a lock whose pid is gone", async () => {
    await writeFile(file, JSON.stringify({ pid: await deadPid(), started: "Mon Jan  1 00:00:00 2024", token: TOKEN }), { mode: 0o600 });
    expect(await readLockHolder(file)).toBeUndefined();
    const taken = await acquireProcessLock(file);
    expect(taken.ok).toBe(true);
    expect(JSON.parse(await readFile(file, "utf8"))).toMatchObject({ pid: process.pid });
  });

  it("reclaims a lock whose pid was reused by a process with another start time", async () => {
    await writeFile(file, JSON.stringify({ pid: process.pid, started: "Thu Jan  1 00:00:00 1970", token: TOKEN }), { mode: 0o600 });
    expect(await readLockHolder(file)).toBeUndefined();
    expect((await acquireProcessLock(file)).ok).toBe(true);
  });

  it("keeps a live holder found through an injected start-time reader", async () => {
    const startedAt = async (pid: number): Promise<string | undefined> => (pid === 4242 ? "then" : "now");
    await writeFile(file, JSON.stringify({ pid: 4242, started: "then", token: TOKEN }), { mode: 0o600 });
    expect(await acquireProcessLock(file, {}, { startedAt })).toEqual({ ok: false, holder: expect.objectContaining({ pid: 4242 }) });
    expect(await readLockHolder(file, { startedAt })).toMatchObject({ pid: 4242 });
  });

  it("never takes a lock whose holder's start time cannot be read (unknown is not gone)", async () => {
    const startedAt = async (pid: number): Promise<string | undefined> => {
      if (pid === process.pid) return "me";
      throw new Error("ps failed");
    };
    await writeFile(file, JSON.stringify({ pid: 4242, started: "then", token: TOKEN }), { mode: 0o600 });
    expect((await acquireProcessLock(file, {}, { startedAt })).ok).toBe(false);
  });

  it("works when this process's own start time cannot be read (no ps, busybox ps, a busy machine)", async () => {
    const startedAt = async (pid: number): Promise<string | undefined> => {
      if (pid === process.pid) throw new Error("ps failed");
      return undefined;
    };
    const first = await acquireProcessLock(file, {}, { startedAt });
    expect(first.ok).toBe(true);
    expect(await acquireProcessLock(file, {}, { startedAt })).toEqual({ ok: false, holder: expect.objectContaining({ pid: process.pid, started: UNKNOWN_START }) });
    expect(await readLockHolder(file, { startedAt })).toMatchObject({ pid: process.pid });
    if (first.ok) await first.lock.release();
    await expect(withFileLock(join(dir, "app.json"), async () => "done", { startedAt })).resolves.toBe("done");
  });

  it("an unknown start time is live while its pid runs and stale once the pid is gone", async () => {
    const parent = process.ppid;
    await writeFile(file, JSON.stringify({ pid: parent, started: UNKNOWN_START, token: TOKEN }), { mode: 0o600 });
    expect(await readLockHolder(file)).toMatchObject({ pid: parent });
    await rm(file);
    await writeFile(file, JSON.stringify({ pid: await deadPid(), started: UNKNOWN_START, token: TOKEN }), { mode: 0o600 });
    expect(await readLockHolder(file)).toBeUndefined();
  });

  it("a record with this pid but another process instance is stale, whatever its start time says", async () => {
    const own = await processStartedAt(process.pid);
    await writeFile(file, JSON.stringify({ pid: process.pid, started: own, token: TOKEN, instance: "ffffffffffffffffffffffff" }), { mode: 0o600 });
    expect(await readLockHolder(file)).toBeUndefined();
    expect((await acquireProcessLock(file)).ok).toBe(true);
  });

  it("waits for a fresh partial record, and reclaims an old one", async () => {
    await writeFile(file, "", { mode: 0o600 });
    expect(await acquireProcessLock(file)).toEqual({ ok: false, holder: undefined });
    const old = new Date(Date.now() - 60_000);
    await utimes(file, old, old);
    expect((await acquireProcessLock(file)).ok).toBe(true);
  });

  posixOnly("refuses unsafe lock files and leaves them in place", async () => {
    const target = join(dir, "elsewhere.json");
    await writeFile(target, JSON.stringify({ pid: 1, started: "x", token: TOKEN }), { mode: 0o600 });
    await symlink(target, file);
    await expect(acquireProcessLock(file)).rejects.toBeInstanceOf(UnsafeLockFileError);
    await rm(file);

    await link(target, file);
    await expect(acquireProcessLock(file)).rejects.toBeInstanceOf(UnsafeLockFileError);
    await rm(file);

    await writeFile(file, JSON.stringify({ pid: 1, started: "x", token: TOKEN }), { mode: 0o644 });
    await expect(readLockHolder(file)).rejects.toBeInstanceOf(UnsafeLockFileError);
    await rm(file);

    await writeFile(file, "x".repeat(20_000), { mode: 0o600 });
    await expect(acquireProcessLock(file)).rejects.toBeInstanceOf(UnsafeLockFileError);
    expect((await lstat(file)).size).toBe(20_000);
  });

  it("reclaims a stale lock even when a reclaimer died and left its reclaim file behind", async () => {
    const appState = join(dir, "app.json");
    await writeFile(`${appState}.lock`, JSON.stringify({ pid: await deadPid(), started: "Mon Jan  1 00:00:00 2024", token: TOKEN }), { mode: 0o600 });
    // A reclaimer killed between creating its file and writing its record leaves it empty.
    await writeFile(`${appState}.lock.reclaim`, "", { mode: 0o600 });
    const old = new Date(Date.now() - 60_000);
    await utimes(`${appState}.lock.reclaim`, old, old);
    await expect(withFileLock(appState, async () => "written", { timeoutMs: 1_000 })).resolves.toBe("written");
    // One whose record names a dead process is taken over at once.
    await writeFile(`${appState}.lock`, JSON.stringify({ pid: await deadPid(), started: "Mon Jan  1 00:00:00 2024", token: TOKEN }), { mode: 0o600 });
    await writeFile(`${appState}.lock.reclaim`, JSON.stringify({ pid: await deadPid(), started: "Mon Jan  1 00:00:00 2024", token: TOKEN }), { mode: 0o600 });
    await expect(withFileLock(appState, async () => "again", { timeoutMs: 1_000 })).resolves.toBe("again");
    await expect(lstat(`${appState}.lock.reclaim`)).rejects.toThrow();
  });

  it("never takes over a reclaim file held by a live reclaimer", async () => {
    await writeFile(file, JSON.stringify({ pid: await deadPid(), started: "Mon Jan  1 00:00:00 2024", token: TOKEN }), { mode: 0o600 });
    const startedAt = async (pid: number): Promise<string | undefined> => (pid === 4242 ? "then" : undefined);
    await writeFile(`${file}.reclaim`, JSON.stringify({ pid: 4242, started: "then", token: TOKEN }), { mode: 0o600 });
    expect((await acquireProcessLock(file, {}, { startedAt })).ok).toBe(false);
    expect(JSON.parse(await readFile(`${file}.reclaim`, "utf8"))).toMatchObject({ pid: 4242 });
  });

  it("a release never removes another holder's lock", async () => {
    const first = await acquireProcessLock(file);
    if (!first.ok) throw new Error("expected the lock");
    await rm(file);
    const second = await acquireProcessLock(file);
    expect(second.ok).toBe(true);
    await first.lock.release();
    expect(JSON.parse(await readFile(file, "utf8"))).toMatchObject({ token: second.ok ? second.lock.token : "" });
  });
});

describe("processStartedAt", () => {
  it("reads this process's start time and nothing for a pid that is gone", async () => {
    expect(await processStartedAt(process.pid)).toEqual(expect.any(String));
    expect(await processStartedAt(await deadPid())).toBeUndefined();
    expect(await processStartedAt(-1)).toBeUndefined();
  });
});

describe("linuxStartTime", () => {
  it("reads field 22 of /proc/<pid>/stat after the command name, whatever the name holds", () => {
    const fields = Array.from({ length: 50 }, (_, i) => String(i + 3));
    const stat = `4242 (we ird) (name) ${fields.join(" ")}`;
    expect(linuxStartTime(stat, "boot-1")).toBe("linux:boot-1:22");
    expect(linuxStartTime("4242 (x", "boot-1")).toBeUndefined();
  });
});

describe("withFileLock", () => {
  it("runs concurrent read-modify-writes in this process one at a time", async () => {
    const target = join(dir, "counter.json");
    await writeFile(target, "0");
    const bump = (): Promise<void> => withFileLock(target, async () => {
      const value = Number(await readFile(target, "utf8"));
      await new Promise((resolve) => setTimeout(resolve, 2));
      await writeFile(target, String(value + 1));
    });
    await Promise.all(Array.from({ length: 20 }, bump));
    expect(await readFile(target, "utf8")).toBe("20");
    await expect(lstat(`${target}.lock`)).rejects.toThrow();
  });

  it("releases the lock when the update throws", async () => {
    const target = join(dir, "x.json");
    await expect(withFileLock(target, async () => { throw new Error("boom"); })).rejects.toThrow("boom");
    await expect(lstat(`${target}.lock`)).rejects.toThrow();
  });

  it("gives up after its timeout while a live holder keeps the lock", async () => {
    const target = join(dir, "held.json");
    const held = await acquireProcessLock(`${target}.lock`);
    expect(held.ok).toBe(true);
    await expect(withFileLock(target, async () => "never", { timeoutMs: 80 })).rejects.toThrow(/Timed out/);
  });

  it("creates the folder of the locked file when it is missing", async () => {
    const target = join(dir, "new", "deeper", "state.json");
    expect(await withFileLock(target, async () => "ran")).toBe("ran");
  });
});
