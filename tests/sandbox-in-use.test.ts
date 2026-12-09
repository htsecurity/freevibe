/**
 * RF-5 (web spec §10.2): a project's sandbox copy is used by one process at a time. Before this check a
 * second process (a second TUI, `-p --sandbox`, the web) entering the same project's sandbox ran
 * `fresh`'s delete and the active → parked rename on the copy the first one was working in. The check
 * and the claim are one O_EXCL lock taken before anything touches the copy; it is released when the
 * session closes or the open fails. The VM part is faked (openSandboxSession), nothing else is.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { lstat, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OpenSandboxResult } from "../src/agent/sandbox/session.js";
import { freevibePaths } from "../src/lib/paths.js";
import { processStartedAt, readLockHolder } from "../src/lib/process-lock.js";
import { createTempProject, type TempProject } from "./helpers/temp-project.js";

const opened = vi.hoisted(() => ({ calls: 0, result: "ok" as "ok" | "fail", closed: 0 }));

vi.mock("../src/agent/sandbox/session.js", () => ({
  openSandboxSession: async (): Promise<unknown> => {
    opened.calls += 1;
    if (opened.result === "fail") return { ok: false, failure: { kind: "no-engine" } };
    return { ok: true, networkMode: () => "none", setNetwork: async () => true, recheck: async () => true, close: async () => { opened.closed += 1; } };
  },
}));

const { openPersistentSandbox, resetProjectSandbox, sandboxIdForProject } = await import("../src/agent/sandbox/manager.js");
const { workspacePaths } = await import("../src/agent/sandbox/workspace/layout.js");

let project: TempProject;
let sleeper: ChildProcess | undefined;

const lockFile = (): string => join(freevibePaths().sandboxes, `${sandboxIdForProject(project.root)}.open.lock`);

beforeEach(async () => {
  project = await createTempProject({ "a.txt": "a\n" });
  opened.calls = 0;
  opened.closed = 0;
  opened.result = "ok";
});

afterEach(async () => {
  sleeper?.kill();
  sleeper = undefined;
  await project.cleanup();
});

async function heldByAnotherProcess(): Promise<void> {
  sleeper = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { stdio: "ignore" });
  await mkdir(freevibePaths().sandboxes, { recursive: true, mode: 0o700 });
  await writeFile(lockFile(), JSON.stringify({ pid: sleeper.pid, started: await processStartedAt(sleeper.pid ?? 0), token: "0123456789abcdef01234567" }), { mode: 0o600 });
}

async function liveCopy(): Promise<string> {
  const paths = workspacePaths(sandboxIdForProject(project.root));
  await mkdir(paths.workspace, { recursive: true });
  const file = join(paths.workspace, "work-in-progress.txt");
  await writeFile(file, "the other process is editing this\n");
  return file;
}

describe("RF-5: entering a project's sandbox another process has open", () => {
  it("is refused before anything touches the copy, even with fresh", async () => {
    const copy = await liveCopy();
    await heldByAnotherProcess();

    const result = await openPersistentSandbox({ projectRoot: project.root, gatewayPort: 1, fresh: true });

    expect(result).toMatchObject({ ok: false, inUse: { pid: sleeper?.pid } });
    expect(opened.calls).toBe(0);
    expect(await readFile(copy, "utf8")).toBe("the other process is editing this\n");
  });

  it("is refused for a second open in the same process too (one session per copy)", async () => {
    const first = await openPersistentSandbox({ projectRoot: project.root, gatewayPort: 1 });
    expect(first.ok).toBe(true);
    const second = await openPersistentSandbox({ projectRoot: project.root, gatewayPort: 1, fresh: true });
    expect(second).toMatchObject({ ok: false, inUse: { pid: process.pid } });
    if (first.ok) await first.close();
  });

  it("holds the lock while open and releases it on close", async () => {
    const session = await openPersistentSandbox({ projectRoot: project.root, gatewayPort: 1 });
    expect(await readLockHolder(lockFile())).toMatchObject({ pid: process.pid });
    if (session.ok) await session.close();
    expect(opened.closed).toBe(1);
    await expect(lstat(lockFile())).rejects.toThrow();
    expect((await openPersistentSandbox({ projectRoot: project.root, gatewayPort: 1 })).ok).toBe(true);
  });

  it("releases the lock when the open fails", async () => {
    opened.result = "fail";
    const result: OpenSandboxResult | { ok: false } = await openPersistentSandbox({ projectRoot: project.root, gatewayPort: 1 });
    expect(result).toMatchObject({ ok: false, failure: { kind: "no-engine" } });
    await expect(lstat(lockFile())).rejects.toThrow();
  });

  it("takes over the lock of a process that is gone", async () => {
    await heldByAnotherProcess();
    const child = sleeper;
    child?.kill();
    await new Promise((resolve) => child?.on("exit", resolve));
    const session = await openPersistentSandbox({ projectRoot: project.root, gatewayPort: 1 });
    expect(session.ok).toBe(true);
    if (session.ok) await session.close();
  });
});

describe("RF-5: /sandbox reiniciar (resetProjectSandbox) and a copy another session has open (S1-R1-06)", () => {
  it("refuses to delete the copy another process has open", async () => {
    const copy = await liveCopy();
    await heldByAnotherProcess();

    expect(await resetProjectSandbox(project.root)).toMatchObject({ ok: false, inUse: { pid: sleeper?.pid } });
    expect(await readFile(copy, "utf8")).toBe("the other process is editing this\n");
  });

  it("deletes the copy when nobody has it open, and leaves the lock free", async () => {
    const copy = await liveCopy();

    expect(await resetProjectSandbox(project.root)).toEqual({ ok: true });
    await expect(lstat(copy)).rejects.toThrow();
    await expect(lstat(lockFile())).rejects.toThrow();
  });
});
