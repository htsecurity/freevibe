/**
 * Writing tools (spec §4.3, §4.6 write guard, §5.1 / §15.4 file rows): write_file, edit_file, the
 * edit cascade, CRLF/BOM round trips, the ledger and atomic writes.
 */
import { chmod, readFile, readdir, stat, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PROTECTED_FILE_RESULT, createDenyContext, type DenyContext } from "../src/agent/fs/deny.js";
import { REDACTED_MARKER_ERROR } from "../src/agent/fs/secret-set.js";
import { ALREADY_APPLIED, EMPTY_OLD_STRING, SAME_STRINGS } from "../src/agent/tools/edit-match.js";
import { createEditFileTool } from "../src/agent/tools/edit-file.js";
import { CHANGED_SINCE_READ, READ_FIRST, createFileLedger, type FileLedger } from "../src/agent/tools/file-ledger.js";
import { createReadFileTool } from "../src/agent/tools/read-file.js";
import { PLAN_MODE_REFUSAL, SECRET_LINE_REFUSAL, TOO_LARGE_CONTENT, createWriteFileTool } from "../src/agent/tools/write-file.js";
import type { AnswerOrigin, HostToolContext, PermissionMode, PreparedCall, SandboxToolContext, Tool, ToolContext, ToolResult } from "../src/agent/types.js";
import type { HostExecutor, SandboxExecutor } from "../src/agent/sandbox/types.js";
import { fakeSandboxExecutor } from "./helpers/fake-sandbox-executor.js";
import { createTempProject, type TempProject } from "./helpers/temp-project.js";

const ORIGIN: AnswerOrigin = { provider: "mock", model: "m" };
const CURLY_OPEN = String.fromCharCode(0x201c);
const CURLY_CLOSE = String.fromCharCode(0x201d);
const EM_DASH = String.fromCharCode(0x2014);
const NBSP = String.fromCharCode(0xa0);
const BOM = String.fromCharCode(0xfeff);

const NO_REDACTION = { redact: (text: string) => text, redactCommandOutput: (text: string) => text, longestSecret: 0 };

function hostContext(root: string, overrides: Partial<HostToolContext> = {}): HostToolContext {
  const executor: HostExecutor = { kind: "host", root, shellLabel: "/bin/bash", run: () => Promise.reject(new Error("no commands")) };
  return { root, signal: new AbortController().signal, mode: "auto-edit", outBudgetChars: 40_000, redactor: NO_REDACTION, executor, ...overrides };
}

function sandboxContext(executor: SandboxExecutor, mode: PermissionMode): SandboxToolContext {
  return { root: executor.root, signal: new AbortController().signal, mode, outBudgetChars: 40_000, redactor: NO_REDACTION, executor };
}

interface Ran {
  readonly prepared?: PreparedCall<unknown>;
  readonly result?: ToolResult;
  readonly content: string;
  readonly ok: boolean;
}

async function run<A>(tool: Tool<A>, raw: unknown, context: ToolContext): Promise<Ran> {
  const parsed = tool.parse(raw);
  if (!parsed.ok) return { content: parsed.error, ok: false };
  const prepared = await tool.prepare(parsed.args, context, ORIGIN);
  if (prepared.refusal !== undefined) return { prepared, content: prepared.refusal, ok: false };
  const result = await tool.execute(prepared.args, context);
  return { prepared, result, content: result.content, ok: result.ok };
}

let project: TempProject;
let deny: DenyContext;
let ledger: FileLedger;
let context: ToolContext;
let tools: { read: Tool<object>; write: Tool<object>; edit: Tool<object> };

const text = (rel: string): Promise<string> => readFile(project.path(rel), "utf8");
const read = (rel: string): Promise<Ran> => run(tools.read, { path: rel }, context);
const edit = (rel: string, oldString: string, newString: string, extra: object = {}): Promise<Ran> =>
  run(tools.edit, { path: rel, old_string: oldString, new_string: newString, ...extra }, context);

beforeEach(async () => {
  project = await createTempProject({ "src/a.ts": "const a = 1;\nconst b = 2;\nexport { a, b };\n", ".env": "TOKEN=x\n" });
  deny = await createDenyContext(project.root);
  ledger = createFileLedger();
  context = hostContext(project.root);
  tools = {
    read: createReadFileTool({ deny, ledger }),
    write: createWriteFileTool({ deny, ledger }),
    edit: createEditFileTool({ deny, ledger }),
  };
});

afterEach(async () => {
  await project.cleanup();
});

describe("write_file", () => {
  it("creates a new file (and its folders) and counts it as read", async () => {
    const out = await run(tools.write, { path: "lib/deep/new.ts", content: "one\ntwo\n" }, context);
    expect(out).toMatchObject({ ok: true, content: "Created lib/deep/new.ts (2 lines)." });
    expect(await text("lib/deep/new.ts")).toBe("one\ntwo\n");
    expect((await edit("lib/deep/new.ts", "two", "three")).ok).toBe(true);
  });

  it("needs a read before replacing a non-empty file, and a fresh one after an outside change", async () => {
    expect(await run(tools.write, { path: "src/a.ts", content: "x" }, context)).toMatchObject({ ok: false, content: READ_FIRST });
    await read("src/a.ts");
    await writeFile(project.path("src/a.ts"), "changed by the user\n");
    expect(await run(tools.write, { path: "src/a.ts", content: "x" }, context)).toMatchObject({ ok: false, content: CHANGED_SINCE_READ });
    await read("src/a.ts");
    expect(await run(tools.write, { path: "src/a.ts", content: "x\n" }, context)).toMatchObject({ ok: true, content: "Wrote src/a.ts (+1 −1)." });
    expect(await text("src/a.ts")).toBe("x\n");
  });

  it("replaces an empty file without a read", async () => {
    await project.write("empty.txt", "");
    expect((await run(tools.write, { path: "empty.txt", content: "now\n" }, context)).ok).toBe(true);
  });

  it("appends to a file it has read, and refuses to append unread", async () => {
    expect((await run(tools.write, { path: "src/a.ts", content: "more\n", append: "true" }, context)).content).toBe(READ_FIRST);
    await read("src/a.ts");
    const out = await run(tools.write, { path: "src/a.ts", content: "// more\n", append: true }, context);
    expect(out).toMatchObject({ ok: true, content: "Appended to src/a.ts (+1 lines)." });
    expect(await text("src/a.ts")).toBe("const a = 1;\nconst b = 2;\nexport { a, b };\n// more\n");
    expect((await run(tools.write, { path: "src/a.ts", content: "// again\n", append: true }, context)).ok).toBe(true);
  });

  it("keeps the file mode on overwrite and leaves no temp file", async () => {
    await project.write("run.sh", "echo hi\n");
    await chmod(project.path("run.sh"), 0o755);
    await read("run.sh");
    await run(tools.write, { path: "run.sh", content: "echo bye\n" }, context);
    if (process.platform !== "win32") expect((await stat(project.path("run.sh"))).mode & 0o777).toBe(0o755);
    expect((await readdir(project.root)).filter((name) => name.includes(".tmp"))).toEqual([]);
  });

  it("refuses protected, outside and symlinked targets", async () => {
    expect((await run(tools.write, { path: ".env", content: "x" }, context)).content).toBe(PROTECTED_FILE_RESULT);
    expect((await run(tools.write, { path: ".git/hooks/pre-commit", content: "x" }, context)).content).toBe(PROTECTED_FILE_RESULT);
    expect((await run(tools.write, { path: "../outside/x.txt", content: "x" }, context)).content).toBe("Paths must stay inside the project folder.");
    await symlink(project.path("src/a.ts"), project.path("link.ts"));
    await read("link.ts");
    expect((await run(tools.write, { path: "link.ts", content: "x" }, context)).content).toBe("link.ts is a symbolic link; change the file it points to instead.");
    expect(await text("src/a.ts")).toBe("const a = 1;\nconst b = 2;\nexport { a, b };\n");
  });

  it("refuses content over 1 MB and a new [redacted] marker", async () => {
    expect((await run(tools.write, { path: "big.txt", content: "x".repeat(1024 * 1024 + 1) }, context)).content).toBe(TOO_LARGE_CONTENT);
    expect((await run(tools.write, { path: "k.ts", content: 'const key = "[redacted]";' }, context)).content).toBe(REDACTED_MARKER_ERROR);
  });

  it("never repairs broken JSON for a write", async () => {
    const out = await run(tools.write, '{"path": "x.ts", "content": "abc', context);
    expect(out.content).toMatch(/^Invalid arguments for write_file: the arguments are not valid JSON/);
  });
});

describe("permissions for writes (§5.1, §15.4)", () => {
  it("ask mode prompts with a diff built from the exact bytes, then writes those bytes", async () => {
    await read("src/a.ts");
    const ask = hostContext(project.root, { mode: "ask" });
    const parsed = tools.edit.parse({ path: "src/a.ts", old_string: "const b = 2;", new_string: "const b = 3;\nconst c = 4;" });
    if (!parsed.ok) throw new Error(parsed.error);
    const prepared = await tools.edit.prepare(parsed.args, ask, ORIGIN);
    expect(prepared.permission).toMatchObject({ kind: "file", tool: "edit_file", requestedBy: ORIGIN });
    const diff = prepared.permission?.kind === "file" ? prepared.permission.diff : undefined;
    expect(diff).toMatchObject({ path: "src/a.ts", added: 2, removed: 1, isNewFile: false });
    expect(await text("src/a.ts")).toBe("const a = 1;\nconst b = 2;\nexport { a, b };\n");
    const result = await tools.edit.execute(prepared.args, ask);
    expect(result).toMatchObject({ ok: true, diff });
    expect(await text("src/a.ts")).toBe("const a = 1;\nconst b = 3;\nconst c = 4;\nexport { a, b };\n");
  });

  it("does not write when the file changed between the prompt and the answer", async () => {
    await read("src/a.ts");
    const ask = hostContext(project.root, { mode: "ask" });
    const parsed = tools.edit.parse({ path: "src/a.ts", old_string: "1", new_string: "9" });
    if (!parsed.ok) throw new Error(parsed.error);
    const prepared = await tools.edit.prepare(parsed.args, ask, ORIGIN);
    await writeFile(project.path("src/a.ts"), "edited meanwhile\n");
    expect(await tools.edit.execute(prepared.args, ask)).toMatchObject({ ok: false, content: CHANGED_SINCE_READ });
    expect(await text("src/a.ts")).toBe("edited meanwhile\n");
  });

  it("plan mode refuses without reading; auto-edit and sandbox sessions do not prompt", async () => {
    const plan = await run(tools.write, { path: "p.txt", content: "x" }, hostContext(project.root, { mode: "plan" }));
    expect(plan.content).toBe(PLAN_MODE_REFUSAL);
    expect((await run(tools.write, { path: "q.txt", content: "x" }, hostContext(project.root, { mode: "auto-edit" }))).prepared?.permission).toBeUndefined();
    const sandbox = fakeSandboxExecutor({ root: project.root, projectRoot: join(project.base, "real-project") });
    const out = await run(tools.write, { path: "r.txt", content: "x" }, sandboxContext(sandbox.executor, "ask"));
    expect(out.prepared?.permission).toBeUndefined();
    expect(out.ok).toBe(true);
    expect((await run(tools.write, { path: "s.txt", content: "x" }, sandboxContext(sandbox.executor, "plan"))).content).toBe(PLAN_MODE_REFUSAL);
  });

  it("refuses a context whose root differs from the deny context's", async () => {
    const other = hostContext(project.outside);
    expect((await run(tools.write, { path: "x.txt", content: "x" }, other)).content).toMatch(/set up for another folder/);
  });
});

describe("edit_file cascade (§4.3)", () => {
  beforeEach(async () => {
    await read("src/a.ts");
  });

  it("edits exactly and reports the changed lines with the new region", async () => {
    const out = await edit("src/a.ts", "const b = 2;", "const b = 20;\nconst c = 30;");
    expect(out.content).toBe("Edited src/a.ts lines 2–3 (+2 −1).\n2: const b = 20;\n3: const c = 30;");
  });

  it("matches across curly quotes, dashes and no-break spaces, replacing the original span", async () => {
    await project.write("q.md", `He said ${CURLY_OPEN}hi${CURLY_CLOSE} ${EM_DASH} twice.${NBSP}End\n`);
    await read("q.md");
    expect((await edit("q.md", 'said "hi" - twice. End', "said bye")).ok).toBe(true);
    expect(await text("q.md")).toBe("He said bye\n");
  });

  it("matches NFC against NFD", async () => {
    await project.write("n.txt", `cafe${String.fromCharCode(0x301)} au lait\n`);
    await read("n.txt");
    expect((await edit("n.txt", `caf${String.fromCharCode(0xe9)} au`, "tea with")).ok).toBe(true);
    expect(await text("n.txt")).toBe("tea with lait\n");
  });

  it("ignores trailing whitespace per line as a last stage", async () => {
    await project.write("t.py", "def f():   \n    return 1\t\n");
    await read("t.py");
    expect((await edit("t.py", "def f():\n    return 1", "def f():\n    return 2")).ok).toBe(true);
    expect(await text("t.py")).toBe("def f():\n    return 2\t\n");
  });

  it("lists up to 5 line numbers when old_string matches several places; replace_all replaces all", async () => {
    await project.write("m.txt", Array.from({ length: 7 }, () => "x = 1").join("\n"));
    await read("m.txt");
    expect((await edit("m.txt", "x = 1", "x = 2")).content).toBe(
      "old_string matches 7 places (lines 1, 2, 3, 4, 5, …). Include more surrounding lines so it matches once, or set replace_all to true.",
    );
    const all = await edit("m.txt", "x = 1", "x = 2", { replace_all: "true" });
    expect(all.content.split("\n")[0]).toBe("Edited m.txt 7 replacements, lines 1–7 (+7 −7).");
    expect(await text("m.txt")).toBe(Array.from({ length: 7 }, () => "x = 2").join("\n"));
  });

  it("says when the edit looks already applied", async () => {
    expect((await edit("src/a.ts", "const b = 5;", "const b = 2;")).content).toBe(ALREADY_APPLIED);
  });

  it("shows the closest lines on a miss", async () => {
    const out = await edit("src/a.ts", "const a = 1;\nconst b = 99;", "const zz = 0;");
    expect(out.content).toBe("old_string was not found in the file. Closest lines in the file:\n1: const a = 1;\n2: const b = 2;\n3: export { a, b };");
  });

  it("strips copied 'N: ' prefixes and retries once", async () => {
    const out = await edit("src/a.ts", "2: const b = 2;\n3: export { a, b };", "2: const b = 7;\n3: export { a, b };");
    expect(out.ok).toBe(true);
    expect(await text("src/a.ts")).toBe("const a = 1;\nconst b = 7;\nexport { a, b };\n");
  });

  it("rejects an empty old_string and identical strings", async () => {
    expect((await edit("src/a.ts", "", "x")).content).toBe(EMPTY_OLD_STRING);
    expect((await edit("src/a.ts", "a", "a")).content).toBe(SAME_STRINGS);
  });

  it("needs a read first and refuses to create files", async () => {
    await project.write("unread.txt", "abc\n");
    expect((await edit("unread.txt", "abc", "def")).content).toBe(READ_FIRST);
    expect((await edit("ghost.txt", "abc", "def")).content).toBe("File not found: ghost.txt. To create a file use write_file.");
  });

  it("round-trips CRLF line endings and a BOM", async () => {
    await writeFile(project.path("win.txt"), `${BOM}first\r\nsecond\r\nthird\r\n`);
    await read("win.txt");
    expect((await edit("win.txt", "second\nthird", "2nd\nthird\nfourth")).ok).toBe(true);
    expect(await readFile(project.path("win.txt"), "utf8")).toBe(`${BOM}first\r\n2nd\r\nthird\r\nfourth\r\n`);
  });

  it("refuses a binary or non-UTF-8 file", async () => {
    await writeFile(project.path("latin1.txt"), Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]));
    await read("latin1.txt");
    expect((await edit("latin1.txt", "caf", "tea")).content).toBe("latin1.txt is not UTF-8 text; edit_file cannot change it safely.");
  });

  it("refuses to add a [redacted] marker but keeps existing ones", async () => {
    await project.write("plain.ts", "const x = 1;\n");
    await read("plain.ts");
    expect((await edit("plain.ts", "const x = 1;", 'const y = "[redacted]";')).content).toBe(REDACTED_MARKER_ERROR);
    await project.write("cfg.ts", 'const key = "[redacted]";\nconst x = 1;\n');
    await read("cfg.ts");
    // A file that keeps a secret line gets no new hidden text at all: the secret-line answer comes first.
    expect((await edit("cfg.ts", "const x = 1;", 'const y = "[redacted]";')).content).toBe(SECRET_LINE_REFUSAL);
    expect((await edit("cfg.ts", "const x = 1;", "const x = 2;")).ok).toBe(true);
  });
});

describe("file ledger staleness", () => {
  it("tracks reads, writes and outside changes; clear() forgets everything", async () => {
    await read("src/a.ts");
    expect((await edit("src/a.ts", "const a = 1;", "const a = 11;")).ok).toBe(true);
    expect((await edit("src/a.ts", "const a = 11;", "const a = 12;")).ok).toBe(true);
    await writeFile(project.path("src/a.ts"), "const a = 13;\n");
    expect((await edit("src/a.ts", "const a = 13;", "const a = 14;")).content).toBe(CHANGED_SINCE_READ);
    await read("src/a.ts");
    ledger.clear();
    expect((await edit("src/a.ts", "const a = 13;", "const a = 14;")).content).toBe(READ_FIRST);
  });
});
