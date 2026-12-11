/**
 * 0.5.2 item 5: after release() a late record (an aborted turn's tool result or its end) still lands, but
 * holds the session lock only while it writes: before, it took the lock again and nothing ever freed it.
 * And the session's folders and lock folder are fixed when the session starts or is resumed, like its file,
 * so a FREEVIBE_HOME changed later (the e2e rigs restore theirs on close) never splits them across homes.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSessionStore } from "../src/agent/session-store.js";
import { freevibePaths } from "../src/lib/paths.js";
import { createTempProject, type TempProject } from "./helpers/temp-project.js";

const plain = { redact: (text: string): string => text };
const locksIn = (home: string): readonly string[] => {
  const dir = join(home, "locks", "sessions");
  return existsSync(dir) ? readdirSync(dir) : [];
};

let project: TempProject;
beforeEach(async () => { project = await createTempProject({ "a.txt": "a\n" }); });
afterEach(async () => { await project.cleanup(); });

describe("a released session writer", () => {
  it("a late append after release still lands, and leaves no lock behind", async () => {
    const store = createSessionStore({ redactor: plain });
    const writer = store.start(project.root);
    await writer.append({ role: "user", text: "hola" });
    await writer.release();
    expect(locksIn(project.home)).toEqual([]);
    await writer.append({ role: "user", text: "tarde" });
    expect(locksIn(project.home)).toEqual([]);
    const lines = readFileSync(join(freevibePaths().sessions, `${writer.id}.jsonl`), "utf8").trim().split("\n");
    expect(lines.some((line) => line.includes("tarde"))).toBe(true);
  });

  it("keeps its lock folder when FREEVIBE_HOME changes after the session started", async () => {
    const store = createSessionStore({ redactor: plain });
    const writer = store.start(project.root);
    const started = project.home;
    const other = join(project.base, "other-home");
    process.env.FREEVIBE_HOME = other; // what a rig's close does; createTempProject's cleanup restores it
    await writer.append({ role: "user", text: "hola" });
    expect(locksIn(started)).toEqual([`${writer.id}.lock`]);
    expect(existsSync(other)).toBe(false);
    await writer.release();
    expect(locksIn(started)).toEqual([]);
  });

  it("a resumed writer keeps its folders too: a late record after release lands in the home it resumed in", async () => {
    const store = createSessionStore({ redactor: plain });
    const first = store.start(project.root);
    await first.append({ role: "user", text: "hola" });
    await first.release();
    const resumed = await store.resume(first.id, { projectRoot: project.root, markLedgerStale: () => undefined });
    if (!resumed.ok) throw new Error(`resume failed: ${resumed.reason}`);
    const started = project.home;
    const other = join(project.base, "other-home");
    process.env.FREEVIBE_HOME = other;
    await resumed.writer.release();
    await resumed.writer.append({ role: "user", text: "tarde" });
    expect(existsSync(other)).toBe(false);
    expect(locksIn(started)).toEqual([]);
    expect(readFileSync(join(started, "sessions", `${first.id}.jsonl`), "utf8")).toContain("tarde");
  });
});
