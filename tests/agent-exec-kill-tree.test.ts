import { afterEach, describe, expect, it, vi } from "vitest";
import { KILL_GRACE_MS, killTree, killTreeNow, taskkillPath, type KillTreeDeps } from "../src/agent/exec/kill-tree.js";

interface Recorder {
  readonly deps: KillTreeDeps;
  readonly signals: [number, NodeJS.Signals | 0][];
  readonly execs: [string, readonly string[]][];
}

function recorder(platform: NodeJS.Platform, aliveAfterTerm: boolean): Recorder {
  const signals: [number, NodeJS.Signals | 0][] = [];
  const execs: [string, readonly string[]][] = [];
  let alive = true;
  const deps: KillTreeDeps = {
    platform,
    systemRoot: "D:\\Win",
    signal: (pid, signal) => {
      signals.push([pid, signal]);
      if (signal === "SIGTERM" && !aliveAfterTerm) alive = false;
      if (signal === "SIGKILL") alive = false;
      if (signal === 0 && !alive) throw Object.assign(new Error("no such process"), { code: "ESRCH" });
    },
    execFile: (file, args, _options, callback) => {
      execs.push([file, args]);
      callback(null);
    },
    execFileSync: (file, args) => {
      execs.push([file, args]);
    },
  };
  return { deps, signals, execs };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("kill-tree (§5.4)", () => {
  it("POSIX: SIGTERM to the process group, then SIGKILL after 2 s if it is still alive", async () => {
    vi.useFakeTimers();
    const { deps, signals } = recorder("linux", true);
    const done = killTree(1234, deps);
    expect(signals).toEqual([[-1234, "SIGTERM"]]);
    await vi.advanceTimersByTimeAsync(KILL_GRACE_MS - 1);
    expect(signals).toEqual([[-1234, "SIGTERM"]]);
    await vi.advanceTimersByTimeAsync(1);
    await done;
    expect(signals).toEqual([
      [-1234, "SIGTERM"],
      [-1234, 0],
      [-1234, "SIGKILL"],
    ]);
    expect(KILL_GRACE_MS).toBe(2_000);
  });

  it("POSIX: no SIGKILL when the group is gone", async () => {
    vi.useFakeTimers();
    const { deps, signals } = recorder("darwin", false);
    const done = killTree(99, deps);
    await vi.advanceTimersByTimeAsync(KILL_GRACE_MS);
    await done;
    expect(signals).toEqual([
      [-99, "SIGTERM"],
      [-99, 0],
    ]);
  });

  it("POSIX: an already-gone group does not throw", async () => {
    const deps: KillTreeDeps = {
      ...recorder("linux", false).deps,
      signal: () => {
        throw Object.assign(new Error("gone"), { code: "ESRCH" });
      },
      graceMs: 0,
    };
    await expect(killTree(5, deps)).resolves.toBeUndefined();
    expect(() => killTreeNow(5, deps)).not.toThrow();
  });

  it("POSIX killTreeNow sends SIGKILL to the group at once (app exit)", () => {
    const { deps, signals } = recorder("linux", true);
    killTreeNow(77, deps);
    expect(signals).toEqual([[-77, "SIGKILL"]]);
  });

  it("Windows: taskkill /PID <pid> /T /F from System32, never through a shell or PATH", async () => {
    const { deps, execs, signals } = recorder("win32", true);
    await killTree(4321, deps);
    expect(execs).toEqual([["D:\\Win\\System32\\taskkill.exe", ["/PID", "4321", "/T", "/F"]]]);
    expect(signals).toEqual([]);
    killTreeNow(4321, deps);
    expect(execs[1]).toEqual(["D:\\Win\\System32\\taskkill.exe", ["/PID", "4321", "/T", "/F"]]);
  });

  it("taskkillPath falls back to C:\\Windows when SystemRoot is missing or not absolute", () => {
    expect(taskkillPath(undefined)).toBe("C:\\Windows\\System32\\taskkill.exe");
    expect(taskkillPath("Windows")).toBe("C:\\Windows\\System32\\taskkill.exe");
    expect(taskkillPath("E:\\W")).toBe("E:\\W\\System32\\taskkill.exe");
  });
});
