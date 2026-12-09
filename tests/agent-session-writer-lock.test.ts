/**
 * RF-6 (web spec §10.1): one process writes a session at a time. Resuming (or continuing) a session
 * another live process writes is refused with `other-process`; within one process writers share the lock.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSessionStore, type SessionStore } from "../src/agent/session-store.js";
import { freevibePaths } from "../src/lib/paths.js";
import { processStartedAt, readLockHolder } from "../src/lib/process-lock.js";
import { createTempProject, type TempProject } from "./helpers/temp-project.js";

const plain = { redact: (text: string): string => text };
const noLedger = { markLedgerStale: () => undefined };
const lockOf = (id: string): string => join(freevibePaths().locks, "sessions", `${id}.lock`);

let project: TempProject;
let store: SessionStore;
let sleeper: ChildProcess | undefined;

beforeEach(async () => {
  project = await createTempProject({ "a.txt": "a\n" });
  store = createSessionStore({ redactor: plain });
});

afterEach(async () => {
  sleeper?.kill();
  sleeper = undefined;
  await project.cleanup();
});

/** A session on disk, written and released by this process. */
async function storedSession(): Promise<string> {
  const writer = store.start(project.root);
  await writer.append({ role: "user", text: "hola" });
  await writer.release();
  return writer.id;
}

/** Plants the lock of `id` as held by another live process. */
async function heldElsewhere(id: string): Promise<void> {
  sleeper = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { stdio: "ignore" });
  const pid = sleeper.pid ?? 0;
  const started = await processStartedAt(pid);
  await mkdir(join(freevibePaths().locks, "sessions"), { recursive: true, mode: 0o700 });
  await writeFile(lockOf(id), JSON.stringify({ pid, started, token: "0123456789abcdef01234567" }), { mode: 0o600 });
}

describe("session-writer lock (RF-6)", () => {
  it("refuses to resume a session another live process is writing, and touches nothing", async () => {
    const id = await storedSession();
    await heldElsewhere(id);
    const file = join(freevibePaths().sessions, `${id}.jsonl`);
    const before = await stat(file);
    const resumed = await store.resume(id, { projectRoot: project.root, ...noLedger });
    expect(resumed).toEqual({ ok: false, reason: "other-process" });
    expect((await stat(file)).mtimeMs).toBe(before.mtimeMs);
  });

  it("resumes once the other process is gone (a stale lock)", async () => {
    const id = await storedSession();
    await heldElsewhere(id);
    const child = sleeper;
    child?.kill();
    await new Promise((resolve) => child?.on("exit", resolve));
    const resumed = await store.resume(id, { projectRoot: project.root, ...noLedger });
    expect(resumed.ok).toBe(true);
    if (resumed.ok) await resumed.writer.release();
  });

  it("a new session's writer takes the lock with its first record and frees it on release", async () => {
    const writer = store.start(project.root);
    expect(await readLockHolder(lockOf(writer.id))).toBeUndefined();
    await writer.append({ role: "user", text: "hola" });
    expect(await readLockHolder(lockOf(writer.id))).toMatchObject({ pid: process.pid });
    await writer.release();
    expect(await readLockHolder(lockOf(writer.id))).toBeUndefined();
  });

  it("the same process may resume a session it is writing; the lock stays until the last writer releases", async () => {
    const writer = store.start(project.root);
    await writer.append({ role: "user", text: "hola" });
    const again = await store.resume(writer.id, { projectRoot: project.root, ...noLedger });
    expect(again.ok).toBe(true);
    await writer.release();
    expect(await readLockHolder(lockOf(writer.id))).toMatchObject({ pid: process.pid });
    if (again.ok) {
      await again.writer.append({ role: "user", text: "otra" });
      await again.writer.release();
    }
    expect(await readLockHolder(lockOf(writer.id))).toBeUndefined();
  });

  it("never puts lock files in the sessions folder", async () => {
    const id = await storedSession();
    const resumed = await store.resume(id, { projectRoot: project.root, ...noLedger });
    expect(resumed.ok).toBe(true);
    const { readdir } = await import("node:fs/promises");
    expect(await readdir(freevibePaths().sessions)).toEqual([`${id}.jsonl`]);
    if (resumed.ok) await resumed.writer.release();
  });
});
