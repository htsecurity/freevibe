/**
 * The write path under races and odd shapes (spec §4.3, §4.4, T5, T6): a symlink planted at a new
 * file's name or a folder swapped for a link between the prompt and the write, `..` through a linked
 * folder, the file mode under the umask, mixed line endings, appends to empty files, and the sandbox
 * auto-approval failing closed when the roots disagree.
 */
import { chmod, mkdir, readFile, readdir, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDenyContext, type DenyContext } from "../src/agent/fs/deny.js";
import { createEditFileTool } from "../src/agent/tools/edit-file.js";
import { READ_FIRST, createFileLedger, type FileLedger } from "../src/agent/tools/file-ledger.js";
import { createReadFileTool } from "../src/agent/tools/read-file.js";
import { createWriteFileTool } from "../src/agent/tools/write-file.js";
import type { AnswerOrigin, HostToolContext, PreparedCall, SandboxToolContext, Tool, ToolContext } from "../src/agent/types.js";
import type { HostExecutor } from "../src/agent/sandbox/types.js";
import { createUndoJournal, projectKey, type UndoJournal } from "../src/agent/undo.js";
import { fakeSandboxExecutor } from "./helpers/fake-sandbox-executor.js";
import { createTempProject, type TempProject } from "./helpers/temp-project.js";

const ORIGIN: AnswerOrigin = { provider: "mock", model: "m" };
const isWin = process.platform === "win32";
const NO_REDACTION = { redact: (text: string) => text, redactCommandOutput: (text: string) => text, longestSecret: 0 };

let project: TempProject;
let deny: DenyContext;
let ledger: FileLedger;
let journal: UndoJournal;
let context: ToolContext;
let tools: { read: Tool<object>; write: Tool<object>; edit: Tool<object> };

function hostContext(root: string, mode: HostToolContext["mode"] = "auto-edit"): HostToolContext {
  const executor: HostExecutor = { kind: "host", root, shellLabel: "/bin/bash", run: () => Promise.reject(new Error("no commands")) };
  return { root, signal: new AbortController().signal, mode, outBudgetChars: 40_000, redactor: NO_REDACTION, executor };
}

async function prepare<A>(tool: Tool<A>, raw: unknown): Promise<PreparedCall<A>> {
  const parsed = tool.parse(raw);
  if (!parsed.ok) throw new Error(parsed.error);
  return tool.prepare(parsed.args, context, ORIGIN);
}

async function run<A>(tool: Tool<A>, raw: unknown): Promise<{ readonly content: string; readonly ok: boolean }> {
  const prepared = await prepare(tool, raw);
  if (prepared.refusal !== undefined) return { content: prepared.refusal, ok: false };
  const result = await tool.execute(prepared.args, context);
  return { content: result.content, ok: result.ok };
}

const exists = (path: string): Promise<boolean> => stat(path).then(
  () => true,
  () => false,
);

beforeEach(async () => {
  project = await createTempProject({ "src/a.ts": "const a = 1;\n", "src/target.ts": "TARGET\n" });
  deny = await createDenyContext(project.root);
  ledger = createFileLedger();
  journal = createUndoJournal({ root: project.root, deny, dir: join(project.home, "undo") });
  context = hostContext(project.root, "ask");
  tools = {
    read: createReadFileTool({ deny, ledger }),
    write: createWriteFileTool({ deny, ledger, undo: journal }),
    edit: createEditFileTool({ deny, ledger, undo: journal }),
  };
});

afterEach(async () => {
  await project.cleanup();
});

describe.skipIf(isWin)("between the prompt and the write", () => {
  it("refuses a symlink planted at the new file's name (wx), writes nothing outside and journals nothing", async () => {
    const prepared = await prepare(tools.write, { path: "notes.md", content: "AGENT\n" });
    expect(prepared.permission?.kind).toBe("file");
    await symlink(join(project.outside, "planted.md"), project.path("notes.md"));
    const result = await tools.write.execute(prepared.args, context);
    expect(result).toMatchObject({ ok: false, content: "The file was created by something else meanwhile; read it first." });
    expect(await exists(join(project.outside, "planted.md"))).toBe(false);
    expect(await journal.turns()).toEqual([]);
  });

  it("does not journal a new file someone else created meanwhile, so /deshacer never deletes it", async () => {
    const prepared = await prepare(tools.write, { path: "report.md", content: "AGENT\n" });
    await writeFile(project.path("report.md"), "USER WORK\n");
    expect((await tools.write.execute(prepared.args, context)).ok).toBe(false);
    expect(await journal.turns()).toEqual([]);
    expect(await journal.plan()).toBeUndefined();
    const projectDir = join(project.home, "undo", projectKey(project.root));
    const [turnId] = await readdir(projectDir);
    const saved = JSON.parse(await readFile(join(projectDir, turnId ?? "", "journal.json"), "utf8")) as { readonly entries: readonly unknown[] };
    expect(saved.entries).toEqual([]);
    // A later write in the same turn reuses the dropped entry's slot.
    expect((await run(tools.write, { path: "other.md", content: "x\n" })).ok).toBe(true);
    const turn = (await journal.turns())[0];
    expect(turn?.files).toEqual(["other.md"]);
    await journal.undo(turn?.id ?? "", { overwriteChanged: true });
    expect(await readFile(project.path("report.md"), "utf8")).toBe("USER WORK\n");
    expect(await exists(project.path("other.md"))).toBe(false);
  });

  it("refuses when the parent folder was swapped for a link to .git/hooks (parent re-realpath)", async () => {
    await mkdir(project.path(".git/hooks"), { recursive: true });
    await mkdir(project.path("tools"));
    const prepared = await prepare(tools.write, { path: "tools/hook.sh", content: "#!/bin/sh\n" });
    expect(prepared.refusal).toBeUndefined();
    await rm(project.path("tools"), { recursive: true });
    await symlink(project.path(".git/hooks"), project.path("tools"));
    const result = await tools.write.execute(prepared.args, context);
    expect(result).toMatchObject({ ok: false, content: "The folder changed while writing; nothing was written." });
    expect(await exists(project.path(".git/hooks/hook.sh"))).toBe(false);
    expect(await journal.turns()).toEqual([]);
  });
});

describe.skipIf(isWin)("symlinked names", () => {
  it("refuses 'jump/../link.ts' when the name it really reaches is a link (physical '..')", async () => {
    await mkdir(project.path("inner/deeper"), { recursive: true });
    await symlink(project.path("inner/deeper"), project.path("jump"));
    await symlink(project.path("src/target.ts"), project.path("inner/link.ts"));
    await run(tools.read, { path: "src/target.ts" });
    context = hostContext(project.root, "auto-edit");
    const out = await run(tools.write, { path: "jump/../link.ts", content: "HIJACK\n" });
    expect(out).toEqual({ ok: false, content: "jump/../link.ts is a symbolic link; change the file it points to instead." });
    expect(await readFile(project.path("src/target.ts"), "utf8")).toBe("TARGET\n");
  });
});

describe("file shape", () => {
  it.skipIf(isWin)("keeps a group-writable mode the umask would narrow", async () => {
    await chmod(project.path("src/a.ts"), 0o664);
    await run(tools.read, { path: "src/a.ts" });
    context = hostContext(project.root, "auto-edit");
    expect((await run(tools.write, { path: "src/a.ts", content: "const a = 2;\n" })).ok).toBe(true);
    expect((await stat(project.path("src/a.ts"))).mode & 0o777).toBe(0o664);
  });

  it("edits a file that mixes CRLF and LF with old_string copied from read_file, keeping each line's ending", async () => {
    await writeFile(project.path("mixed.txt"), "a\r\nb\nc\r\nd\n");
    context = hostContext(project.root, "auto-edit");
    await run(tools.read, { path: "mixed.txt" });
    const out = await run(tools.edit, { path: "mixed.txt", old_string: "b\nc", new_string: "B\nC\nX" });
    expect(out.ok).toBe(true);
    expect(await readFile(project.path("mixed.txt"), "utf8")).toBe("a\r\nB\r\nC\r\nX\r\nd\n");
    expect((await run(tools.edit, { path: "mixed.txt", old_string: "X\nd", new_string: "D" })).ok).toBe(true);
    expect(await readFile(project.path("mixed.txt"), "utf8")).toBe("a\r\nB\r\nC\r\nD\n");
  });

  it("needs a read before appending to an existing empty file (§4.3), not before replacing it", async () => {
    await writeFile(project.path("empty.txt"), "");
    context = hostContext(project.root, "auto-edit");
    expect((await run(tools.write, { path: "empty.txt", content: "x\n", append: true })).content).toBe(READ_FIRST);
    expect((await run(tools.write, { path: "empty.txt", content: "y\n" })).ok).toBe(true);
  });
});

describe("sandbox auto-approval (§15.4)", () => {
  it("asks instead when the executor's root is not the tools' root", async () => {
    const sandbox = fakeSandboxExecutor({ root: project.outside, projectRoot: join(project.base, "real-project") });
    const mismatched: SandboxToolContext = { root: project.root, signal: new AbortController().signal, mode: "ask", outBudgetChars: 40_000, redactor: NO_REDACTION, executor: sandbox.executor };
    context = mismatched;
    const prepared = await prepare(tools.write, { path: "s.txt", content: "x\n" });
    expect(prepared.permission?.kind).toBe("file");
  });
});

describe.skipIf(isWin)("renamed into place", () => {
  it("never reads a file renamed over the target after the plan (sha re-check)", async () => {
    await run(tools.read, { path: "src/a.ts" });
    const prepared = await prepare(tools.write, { path: "src/a.ts", content: "mine\n" });
    await writeFile(project.path("src/b.ts"), "theirs\n");
    await rename(project.path("src/b.ts"), project.path("src/a.ts"));
    expect((await tools.write.execute(prepared.args, context)).ok).toBe(false);
    expect(await readFile(project.path("src/a.ts"), "utf8")).toBe("theirs\n");
  });
});
