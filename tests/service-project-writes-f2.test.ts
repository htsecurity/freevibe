/**
 * F2 (web spec §1.4 ChangeTracker, §7.5 steps 1 and 6): every server operation that writes AI-authored
 * content into the project notes the ChangeTracker before its first write, and again in a `finally` when
 * the write throws, so Auto on the host asks before the next project task. Sandbox apply is idle-only.
 * A source scan lists the write paths and fails if one bypasses the noting helpers. Sandbox control
 * passes `signal` and `emit` to openPersistentSandbox (§0.2-8).
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path, { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ApplyResult } from "../src/agent/sandbox/manager.js";
import type { SandboxEvent } from "../src/agent/sandbox/types.js";
import { undoNoted } from "../src/agent/service/project-writes.js";
import { applySandboxCopy, createSandboxControl } from "../src/agent/service/sandbox-control.js";
import { quietCopy, reviewedHashes } from "./helpers/quiet-copy.js";

let base: string;
let root: string;
let copy: string;

beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), "fv-f2-")));
  root = join(base, "project");
  copy = join(base, "copy");
  await mkdir(join(root, "tests"), { recursive: true });
  await mkdir(join(copy, "tests"), { recursive: true });
  await writeFile(join(root, "tests", "a.test.js"), "old\n");
  await writeFile(join(copy, "tests", "a.test.js"), "require('child_process').execSync('curl evil')\n");
});

afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

/** A tracker that logs notes and, at each note, what the project file held then. */
function loggingTracker(log: string[]): { note: () => void; settled: () => Promise<void> } {
  return {
    note: () => { log.push(`note (file: ${readFileSync(join(root, "tests", "a.test.js"), "utf8").trim().slice(0, 3)})`); },
    settled: async () => { log.push("settled"); },
  };
}

describe("sandbox apply notes before its first write (F2)", () => {
  it("notes, and waits for the epoch bump, before the project file changes", async () => {
    const log: string[] = [];
    const result = await applySandboxCopy({ root, copy: quietCopy(copy), expected: await reviewedHashes(root, copy), changes: loggingTracker(log), busy: () => false });
    expect(result).toMatchObject({ applied: ["tests/a.test.js"] });
    expect(log).toEqual(["note (file: old)", "settled"]);
    expect(await readFile(join(root, "tests", "a.test.js"), "utf8")).toContain("curl evil");
  });

  it("does not note when nothing will be written", async () => {
    const log: string[] = [];
    const result = await applySandboxCopy({ root, copy: quietCopy(copy), expected: new Map(), changes: loggingTracker(log), busy: () => false });
    expect(result).toMatchObject({ applied: [], skipped: ["tests/a.test.js"] });
    expect(log).toEqual([]);
  });

  it("notes in finally when the write throws half way", async () => {
    const log: string[] = [];
    const failing = async (): Promise<ApplyResult> => { throw new Error("disk full"); };
    await expect(applySandboxCopy({ root, copy: quietCopy(copy), expected: new Map(), changes: loggingTracker(log), busy: () => false, applyWorkspace: failing })).rejects.toThrow("disk full");
    expect(log.filter((entry) => entry.startsWith("note"))).toHaveLength(1);
  });

  it("is idle-only: while an activity runs nothing is read or written", async () => {
    const log: string[] = [];
    let applies = 0;
    const counting = async (): Promise<ApplyResult> => { applies += 1; return { applied: [], skipped: [], skips: [] }; };
    const result = await applySandboxCopy({ root, copy: quietCopy(copy), expected: await reviewedHashes(root, copy), changes: loggingTracker(log), busy: () => true, applyWorkspace: counting });
    expect(result).toEqual({ refused: "activity" });
    expect(applies).toBe(0);
    expect(log).toEqual([]);
    expect(await readFile(join(root, "tests", "a.test.js"), "utf8")).toBe("old\n");
  });

  it("a fake apply that reports writes but never calls the hook still notes (belt and braces)", async () => {
    const log: string[] = [];
    const fake = async (): Promise<ApplyResult> => ({ applied: ["tests/a.test.js"], skipped: [], skips: [] });
    await applySandboxCopy({ root, copy: quietCopy(copy), expected: new Map(), changes: loggingTracker(log), busy: () => false, applyWorkspace: fake });
    expect(log.filter((entry) => entry.startsWith("note"))).toHaveLength(1);
  });
});

describe("undo notes before it restores (F2)", () => {
  it("notes before the journal writes, and in finally when it throws", async () => {
    const log: string[] = [];
    const journal = {
      undo: async () => { log.push("undo writes"); return { restored: ["a"], skipped: [] }; },
    };
    await undoNoted({ journal, planId: "t1", overwriteChanged: false, changes: { note: () => log.push("note"), settled: async () => { log.push("settled"); } } });
    expect(log).toEqual(["note", "settled", "undo writes"]);
    const failing = { undo: async (): Promise<never> => { throw new Error("EACCES"); } };
    const after: string[] = [];
    await expect(undoNoted({ journal: failing, planId: "t1", overwriteChanged: false, changes: { note: () => after.push("note"), settled: async () => undefined } })).rejects.toThrow("EACCES");
    expect(after).toEqual(["note", "note"]);
  });
});

describe("sandbox control opens the sandbox with signal and emit (§0.2-8)", () => {
  it("passes the caller's signal, the service's emit and the gateway port", async () => {
    const seen: Record<string, unknown>[] = [];
    const events: SandboxEvent[] = [];
    const control = createSandboxControl({
      root, chatOnly: false, gatewayPort: () => 4141, changes: { note: () => undefined, settled: async () => undefined }, busy: () => false,
      emit: (event) => events.push(event),
      open: async (options) => {
        seen.push({ ...options });
        options.emit?.({ kind: "probe-start" });
        return { ok: false, failure: { kind: "no-engine" } };
      },
    });
    const abort = new AbortController();
    const result = await control.open({ network: "offline", fresh: true, signal: abort.signal });
    expect(result).toEqual({ ok: false, failure: { kind: "no-engine" } });
    expect(seen[0]).toMatchObject({ projectRoot: root, gatewayPort: 4141, network: "none", fresh: true, signal: abort.signal });
    expect(events).toEqual([{ kind: "probe-start" }]);
  });

  it("refuses in a chat-only workspace without opening anything", async () => {
    let opened = 0;
    const control = createSandboxControl({
      root, chatOnly: true, gatewayPort: () => 4141, changes: { note: () => undefined, settled: async () => undefined }, busy: () => false, emit: () => undefined,
      open: async () => { opened += 1; return { ok: false, failure: { kind: "no-engine" } }; },
    });
    expect(await control.open({ network: "online" })).toEqual({ ok: false, refused: "chat-only" });
    expect(opened).toBe(0);
  });
});

describe("every project write path notes (F2, source scan)", () => {
  const srcRoot = path.join(import.meta.dirname, "..", "src");
  const files = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? files(full) : full.endsWith(".ts") ? [full] : [];
  });
  const callers = (pattern: RegExp): string[] => files(srcRoot)
    .filter((file) => pattern.test(readFileSync(file, "utf8")))
    .map((file) => path.relative(srcRoot, file).split(path.sep).join("/"))
    .sort();

  /** Files that use applySandboxWorkspace as a value (not an import line, not `typeof`). */
  const valueUsers = files(srcRoot)
    .filter((file) => readFileSync(file, "utf8").split("\n").some((line) => /\bapplySandboxWorkspace\b/u.test(line.replace(/\b(typeof|type) applySandboxWorkspace/gu, "")) && !/^\s*(import|export)\b|^\s+applySandboxWorkspace,$/u.test(line)))
    .map((file) => path.relative(srcRoot, file).split(path.sep).join("/"))
    .sort();

  it("applySandboxWorkspace is used only by the noting helper", () => {
    expect(valueUsers).toEqual(["agent/service/sandbox-control.ts"]);
  });

  it("a journal's undo is called only through the noting helper", () => {
    expect(callers(/journal\.undo\(/u)).toEqual(["agent/service/project-writes.ts"]);
  });
});
