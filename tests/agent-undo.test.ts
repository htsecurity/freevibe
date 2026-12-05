/**
 * Undo journal (spec §9 /deshacer, §12.2 scenario 15, T10, A6 retention): restores the original bytes,
 * removes files the turn created, asks before overwriting files changed since, one entry per turn.
 */
import { link, mkdir, readFile, readdir, rm, stat, symlink, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDenyContext, type DenyContext } from "../src/agent/fs/deny.js";
import { createEditFileTool } from "../src/agent/tools/edit-file.js";
import { createFileLedger, type FileLedger } from "../src/agent/tools/file-ledger.js";
import { createReadFileTool } from "../src/agent/tools/read-file.js";
import { createWriteFileTool } from "../src/agent/tools/write-file.js";
import type { AnswerOrigin, HostToolContext, Tool } from "../src/agent/types.js";
import type { HostExecutor } from "../src/agent/sandbox/types.js";
import { UNDO_RETENTION_MS, createUndoJournal, projectKey, pruneUndo, type UndoJournal } from "../src/agent/undo.js";
import { createTempProject, type TempProject } from "./helpers/temp-project.js";

const ORIGIN: AnswerOrigin = { provider: "mock", model: "m" };
const isWin = process.platform === "win32";

let project: TempProject;
let deny: DenyContext;
let ledger: FileLedger;
let journal: UndoJournal;
let undoDir: string;
let clock: number;
let context: HostToolContext;
let tools: { read: Tool<object>; write: Tool<object>; edit: Tool<object> };

async function run<A>(tool: Tool<A>, raw: unknown): Promise<{ readonly ok: boolean; readonly content: string }> {
  const parsed = tool.parse(raw);
  if (!parsed.ok) throw new Error(parsed.error);
  const prepared = await tool.prepare(parsed.args, context, ORIGIN);
  if (prepared.refusal !== undefined) return { ok: false, content: prepared.refusal };
  return tool.execute(prepared.args, context);
}

const bytes = (rel: string): Promise<Buffer> => readFile(project.path(rel));
const ORIGINAL = Buffer.from([0xef, 0xbb, 0xbf, ...Buffer.from("first\r\nsecond\r\n")]);

beforeEach(async () => {
  project = await createTempProject({ "src/a.ts": "const a = 1;\n" });
  await writeFile(project.path("win.txt"), ORIGINAL);
  deny = await createDenyContext(project.root);
  ledger = createFileLedger();
  undoDir = join(project.home, "undo");
  clock = Date.UTC(2026, 11, 4, 12);
  journal = createUndoJournal({ root: project.root, deny, dir: undoDir, now: () => clock });
  const executor: HostExecutor = { kind: "host", root: project.root, shellLabel: "/bin/bash", run: () => Promise.reject(new Error("no commands")) };
  context = {
    root: project.root,
    signal: new AbortController().signal,
    mode: "auto-edit",
    outBudgetChars: 40_000,
    redactor: { redact: (text) => text, redactCommandOutput: (text) => text, longestSecret: 0 },
    executor,
  };
  tools = {
    read: createReadFileTool({ deny, ledger }),
    write: createWriteFileTool({ deny, ledger, undo: journal }),
    edit: createEditFileTool({ deny, ledger, undo: journal }),
  };
});

afterEach(async () => {
  await project.cleanup();
});

/** One agent turn: edits win.txt twice, edits src/a.ts, creates two files. */
async function agentTurn(): Promise<string> {
  const id = journal.beginTurn();
  await run(tools.read, { path: "win.txt" });
  await run(tools.read, { path: "src/a.ts" });
  expect((await run(tools.edit, { path: "win.txt", old_string: "second", new_string: "2nd" })).ok).toBe(true);
  expect((await run(tools.edit, { path: "win.txt", old_string: "first", new_string: "1st" })).ok).toBe(true);
  expect((await run(tools.write, { path: "src/a.ts", content: "replaced\n" })).ok).toBe(true);
  expect((await run(tools.write, { path: "new/created.ts", content: "new\n" })).ok).toBe(true);
  return id;
}

describe("undo journal", () => {
  it("restores the original bytes (BOM and CRLF included) and removes created files", async () => {
    const id = await agentTurn();
    expect(await journal.turns()).toEqual([{ id, createdAt: clock, files: ["win.txt", "src/a.ts", "new/created.ts"] }]);
    const plan = await journal.plan();
    expect(plan?.files).toEqual([
      { rel: "win.txt", state: "unchanged", action: "restore" },
      { rel: "src/a.ts", state: "unchanged", action: "restore" },
      { rel: "new/created.ts", state: "unchanged", action: "remove" },
    ]);
    const outcome = await journal.undo(id, { overwriteChanged: false });
    expect(outcome).toEqual({ restored: ["win.txt", "src/a.ts", "new/created.ts"], skipped: [] });
    expect(await bytes("win.txt")).toEqual(ORIGINAL);
    expect((await bytes("src/a.ts")).toString()).toBe("const a = 1;\n");
    await expect(stat(project.path("new/created.ts"))).rejects.toThrow();
    expect(await journal.turns()).toEqual([]);
  });

  it("goes back turn by turn", async () => {
    const first = await agentTurn();
    clock += 1_000;
    const second = journal.beginTurn();
    await run(tools.read, { path: "src/a.ts" });
    await run(tools.write, { path: "src/a.ts", content: "second turn\n" });
    expect((await journal.turns()).map((turn) => turn.id)).toEqual([second, first]);
    await journal.undo(second, { overwriteChanged: false });
    expect((await bytes("src/a.ts")).toString()).toBe("replaced\n");
    await journal.undo(first, { overwriteChanged: false });
    expect((await bytes("src/a.ts")).toString()).toBe("const a = 1;\n");
  });

  it("does not overwrite a file changed since the turn unless told to", async () => {
    const id = await agentTurn();
    await writeFile(project.path("src/a.ts"), "the user's own change\n");
    expect((await journal.plan(id))?.files[1]).toEqual({ rel: "src/a.ts", state: "changed", action: "restore" });
    const declined = await journal.undo(id, { overwriteChanged: false });
    expect(declined.skipped).toEqual([{ rel: "src/a.ts", state: "changed" }]);
    expect((await bytes("src/a.ts")).toString()).toBe("the user's own change\n");
    expect(await bytes("win.txt")).toEqual(ORIGINAL);
  });

  it("overwrites changed files when the user confirms, and recreates deleted ones", async () => {
    const id = await agentTurn();
    await writeFile(project.path("src/a.ts"), "the user's own change\n");
    await unlink(project.path("win.txt"));
    expect((await journal.plan(id))?.files[0]?.state).toBe("missing");
    await journal.undo(id, { overwriteChanged: true });
    expect((await bytes("src/a.ts")).toString()).toBe("const a = 1;\n");
    expect(await bytes("win.txt")).toEqual(ORIGINAL);
  });

  it("starts a turn on its own when a change comes before beginTurn", async () => {
    await run(tools.read, { path: "src/a.ts" });
    await run(tools.write, { path: "src/a.ts", content: "x\n" });
    const [turn] = await journal.turns();
    expect(turn?.files).toEqual(["src/a.ts"]);
  });

  it("is private to the user: folders 0700, files 0600, keyed by project", async () => {
    const id = await agentTurn();
    const turnDir = join(undoDir, projectKey(project.root), id);
    const files = await readdir(turnDir);
    expect(files.sort()).toEqual(["0.bin", "1.bin", "journal.json"]);
    if (!isWin) {
      expect((await stat(turnDir)).mode & 0o777).toBe(0o700);
      for (const name of files) expect((await stat(join(turnDir, name))).mode & 0o777).toBe(0o600);
    }
    const other = createUndoJournal({ root: project.outside, deny, dir: undoDir });
    expect(await other.turns()).toEqual([]);
  });

  it("never restores through a path that became protected or left the project", async () => {
    const id = await agentTurn();
    await rm(project.path("new"), { recursive: true });
    await symlink(project.outside, project.path("new"), isWin ? "junction" : "dir");
    const plan = await journal.plan(id);
    expect(plan?.files[2]).toEqual({ rel: "new/created.ts", state: "blocked", action: "remove" });
    const outcome = await journal.undo(id, { overwriteChanged: true });
    expect(outcome.skipped).toEqual([{ rel: "new/created.ts", state: "blocked" }]);
    expect(await readdir(project.outside)).toEqual([]);
  });

  it("prunes entries older than 7 days", async () => {
    const old = await agentTurn();
    clock += UNDO_RETENTION_MS - 1_000;
    const recent = journal.beginTurn();
    await run(tools.read, { path: "src/a.ts" });
    await run(tools.write, { path: "src/a.ts", content: "recent\n" });
    expect(await pruneUndo(undoDir, clock + 2_000)).toBe(1);
    expect((await journal.turns()).map((turn) => turn.id)).toEqual([recent]);
    expect(old).not.toBe(recent);
    expect(await pruneUndo(undoDir, clock + UNDO_RETENTION_MS + 1)).toBe(1);
    expect(await readdir(undoDir)).toEqual([]);
  });

  it("keeps files skipped as changed in the journal, so they can still be undone", async () => {
    const id = await agentTurn();
    await writeFile(project.path("src/a.ts"), "the user's own change\n");
    await journal.undo(id, { overwriteChanged: false });
    expect(await journal.turns()).toEqual([{ id, createdAt: clock, files: ["src/a.ts"] }]);
    expect((await journal.undo(id, { overwriteChanged: true })).restored).toEqual(["src/a.ts"]);
    expect((await bytes("src/a.ts")).toString()).toBe("const a = 1;\n");
    expect(await journal.turns()).toEqual([]);
  });

  it("refuses turn ids that are not its own", async () => {
    await agentTurn();
    for (const bad of ["", "..", "../x", "000000000000001-zzzzzzzz"]) {
      expect(await journal.undo(bad, { overwriteChanged: true })).toEqual({ restored: [], skipped: [] });
      expect(await journal.plan(bad)).toBeUndefined();
    }
    expect(await readdir(undoDir)).toEqual([projectKey(project.root)]);
    expect(await journal.turns()).toHaveLength(1);
  });
});

describe.skipIf(isWin)("undo never acts through a link", () => {
  beforeEach(async () => {
    await writeFile(project.path("important.md"), "IMPORTANT\n");
  });

  it("does not delete a link's target when a created file became a link (both answers)", async () => {
    for (const overwriteChanged of [false, true]) {
      const id = journal.beginTurn();
      expect((await run(tools.write, { path: "notes.md", content: "notes\n" })).ok).toBe(true);
      await unlink(project.path("notes.md"));
      await symlink(project.path("important.md"), project.path("notes.md"));
      expect((await journal.plan(id))?.files).toEqual([{ rel: "notes.md", state: "blocked", action: "remove" }]);
      expect((await journal.undo(id, { overwriteChanged })).skipped).toEqual([{ rel: "notes.md", state: "blocked" }]);
      expect((await bytes("important.md")).toString()).toBe("IMPORTANT\n");
      await unlink(project.path("notes.md"));
    }
  });

  it("does not write an original into a link's target", async () => {
    const id = journal.beginTurn();
    await run(tools.read, { path: "src/a.ts" });
    expect((await run(tools.write, { path: "src/a.ts", content: "changed\n" })).ok).toBe(true);
    await unlink(project.path("src/a.ts"));
    await symlink(project.path("important.md"), project.path("src/a.ts"));
    expect((await journal.undo(id, { overwriteChanged: true })).skipped).toEqual([{ rel: "src/a.ts", state: "blocked" }]);
    expect((await bytes("important.md")).toString()).toBe("IMPORTANT\n");
  });

  it("does not delete through a folder swapped for a link inside the project, even with identical bytes", async () => {
    for (const overwriteChanged of [false, true]) {
      const id = journal.beginTurn();
      expect((await run(tools.write, { path: "app/index.ts", content: "same\n" })).ok).toBe(true);
      await mkdir(project.path("lib"), { recursive: true });
      await writeFile(project.path("lib/index.ts"), "same\n");
      await rm(project.path("app"), { recursive: true });
      await symlink(project.path("lib"), project.path("app"));
      expect((await journal.plan(id))?.files).toEqual([{ rel: "app/index.ts", state: "blocked", action: "remove" }]);
      await journal.undo(id, { overwriteChanged });
      expect((await bytes("lib/index.ts")).toString()).toBe("same\n");
      await unlink(project.path("app"));
    }
  });

  it("blocks a path that became a hard link to a protected file", async () => {
    const keys = await project.writeHome("keys.env", "GROQ_API_KEY=gsk_secret_value_1234567890\n");
    const id = await agentTurn();
    await unlink(project.path("src/a.ts"));
    await link(keys, project.path("src/a.ts"));
    expect((await journal.plan(id))?.files[1]).toEqual({ rel: "src/a.ts", state: "blocked", action: "restore" });
    expect((await journal.undo(id, { overwriteChanged: true })).skipped).toEqual([{ rel: "src/a.ts", state: "blocked" }]);
    expect(await readFile(keys, "utf8")).toBe("GROQ_API_KEY=gsk_secret_value_1234567890\n");
  });
});

describe.skipIf(isWin)("undo housekeeping", () => {
  it("never follows a symlinked project folder and only removes turn folders it made", async () => {
    await agentTurn();
    const precious = join(project.outside, "precious");
    await mkdir(precious);
    await writeFile(join(precious, "doc.txt"), "keep\n");
    await mkdir(join(precious, "000000000000001-0a1b2c3d"));
    await symlink(precious, join(undoDir, "abcdef0123456789"));
    const own = join(undoDir, projectKey(project.root));
    await writeFile(join(own, "notes.txt"), "not a turn\n");
    await writeFile(join(own, "0"), "not a turn either\n");
    await mkdir(join(undoDir, "not-a-project-key", "000000000000001-0a1b2c3d"), { recursive: true });
    expect(await pruneUndo(undoDir, clock + UNDO_RETENTION_MS + 1)).toBe(1);
    expect(await readFile(join(precious, "doc.txt"), "utf8")).toBe("keep\n");
    expect((await readdir(precious)).sort()).toEqual(["000000000000001-0a1b2c3d", "doc.txt"]);
    expect((await readdir(own)).sort()).toEqual(["0", "notes.txt"]);
    expect(await readdir(join(undoDir, "not-a-project-key"))).toEqual(["000000000000001-0a1b2c3d"]);
  });
});

describe("journal entries whose write never happened", () => {
  it("are never listed or undone (a crash between journaling and writing)", async () => {
    await writeFile(project.path("report.md"), "USER WORK\n");
    const id = "000001764849600000-0a1b2c3d".slice(3);
    const dir = join(undoDir, projectKey(project.root), id);
    await mkdir(dir, { recursive: true });
    const entry = { rel: "report.md", existed: false, writtenSha1: "" };
    await writeFile(join(dir, "journal.json"), JSON.stringify({ version: 1, root: project.root, id, createdAt: clock, entries: [entry] }));
    expect(await journal.turns()).toEqual([]);
    expect((await journal.plan(id))?.files).toEqual([]);
    expect(await journal.undo(id, { overwriteChanged: true })).toEqual({ restored: [], skipped: [] });
    expect(await readFile(project.path("report.md"), "utf8")).toBe("USER WORK\n");
  });
});

