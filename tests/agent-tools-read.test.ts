/**
 * Read-side file tools (spec §4.1, §4.4, §4.5, §4.7): read_file, list_files, grep.
 */
import { chmod, symlink, writeFile } from "node:fs/promises";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PROTECTED_FILE_RESULT, createDenyContext, type DenyContext } from "../src/agent/fs/deny.js";
import { createFileLedger, fingerprintOf, type FileLedger } from "../src/agent/tools/file-ledger.js";
import { GREP_MAX_FILE_BYTES, createGrepTool } from "../src/agent/tools/grep.js";
import { createListFilesTool } from "../src/agent/tools/list-files.js";
import { createReadFileTool, readHardened } from "../src/agent/tools/read-file.js";
import { LIST_MAX_ENTRIES, READ_MAX_LINES } from "../src/agent/tools/truncate.js";
import type { AnswerOrigin, HostToolContext, Tool } from "../src/agent/types.js";
import type { HostExecutor } from "../src/agent/sandbox/types.js";
import { createTempProject, type TempProject } from "./helpers/temp-project.js";

const SECRET = "SUPERSECRETVALUE123";
/** The project's .env is always skipped by a project-wide grep, and grep says so (§4.5). */
const ENV_SKIPPED = "\n[skipped 1 protected file]";
const ORIGIN: AnswerOrigin = { provider: "mock", model: "m" };

function hostContext(root: string, overrides: Partial<HostToolContext> = {}): HostToolContext {
  const executor: HostExecutor = {
    kind: "host",
    root,
    shellLabel: "/bin/bash",
    run: () => Promise.reject(new Error("file-tool tests run no commands")),
  };
  return {
    root,
    signal: new AbortController().signal,
    mode: "ask",
    outBudgetChars: 40_000,
    redactor: { redact: (text) => text.replaceAll(SECRET, "[redacted]"), redactCommandOutput: (text) => text, longestSecret: SECRET.length },
    executor,
    ...overrides,
  };
}

interface Ran {
  readonly content: string;
  readonly ok: boolean;
  readonly refused: boolean;
}

async function run<A>(tool: Tool<A>, raw: unknown, context: HostToolContext): Promise<Ran> {
  const parsed = tool.parse(raw);
  if (!parsed.ok) return { content: parsed.error, ok: false, refused: true };
  const prepared = await tool.prepare(parsed.args, context, ORIGIN);
  if (prepared.refusal !== undefined) return { content: prepared.refusal, ok: false, refused: true };
  const result = await tool.execute(prepared.args, context);
  return { content: result.content, ok: result.ok, refused: false };
}

let project: TempProject;
let deny: DenyContext;
let ledger: FileLedger;
let context: HostToolContext;

beforeEach(async () => {
  project = await createTempProject({
    "src/a.ts": "const a = 1;\nconst b = 2;\nexport { a, b };\n",
    ".env": `TOKEN=${SECRET}\n`,
    ".env.example": "TOKEN=\n",
  });
  deny = await createDenyContext(project.root);
  ledger = createFileLedger();
  context = hostContext(project.root);
});

afterEach(async () => {
  await project.cleanup();
});

describe("read_file", () => {
  const read = (): Tool<{ readonly path: string }> => createReadFileTool({ deny, ledger });

  it("returns numbered lines and records the file in the ledger", async () => {
    const out = await run(read(), { path: "src/a.ts" }, context);
    expect(out).toEqual({ content: "1: const a = 1;\n2: const b = 2;\n3: export { a, b };", ok: true, refused: false });
    const file = await readHardened(project.path("src/a.ts"));
    expect(file.ok && ledger.check(project.path("src/a.ts"), fingerprintOf(file.file.bytes, file.file.mtimeMs))).toBe("current");
  });

  it("honours offset and limit and says how to continue", async () => {
    await project.write("long.txt", Array.from({ length: 50 }, (_, i) => `row ${i + 1}`).join("\n"));
    const out = await run(read(), { path: "long.txt", offset: "10", limit: 3 }, context);
    expect(out.content).toBe("10: row 10\n11: row 11\n12: row 12\n[truncated: 38 more lines — continue with offset: 13]");
    expect((await run(read(), { path: "long.txt", offset: 99 }, context)).content).toBe("offset 99 is past the end of the file (50 lines).");
  });

  it("caps at 2,000 lines, cuts lines over 500 characters and respects the character budget", async () => {
    await project.write("big.txt", Array.from({ length: 2_500 }, (_, i) => `l${i}`).join("\n"));
    const big = await run(read(), { path: "big.txt" }, context);
    expect(big.content.split("\n")).toHaveLength(READ_MAX_LINES + 1);
    expect(big.content).toContain("[truncated: 500 more lines — continue with offset: 2001]");
    await project.write("wide.txt", `${"x".repeat(800)}\n`);
    const wide = await run(read(), { path: "wide.txt" }, context);
    expect(wide.content).toBe(`1: ${"x".repeat(499)}…`);
    const small = await run(read(), { path: "big.txt" }, hostContext(project.root, { outBudgetChars: 2_000 }));
    expect(small.content.length).toBeLessThan(2_100);
    expect(small.content).toMatch(/continue with offset: \d+\]$/);
  });

  it("reports empty, binary and folder targets", async () => {
    await project.write("empty.txt", "");
    await writeFile(project.path("bin.dat"), Buffer.from([1, 2, 0, 3]));
    expect((await run(read(), { path: "empty.txt" }, context)).content).toBe("(empty file)");
    expect(await run(read(), { path: "bin.dat" }, context)).toMatchObject({ ok: false, content: "bin.dat looks like a binary file; it was not read." });
    expect(await run(read(), { path: "src" }, context)).toMatchObject({ ok: false, content: "src is a folder; use list_files." });
    expect(await run(read(), { path: "nope.ts" }, context)).toMatchObject({ ok: false, content: "File not found: nope.ts" });
  });

  it("refuses denied and outside paths before reading", async () => {
    expect(await run(read(), { path: ".env" }, context)).toEqual({ content: PROTECTED_FILE_RESULT, ok: false, refused: true });
    expect((await run(read(), { path: ".env.example" }, context)).ok).toBe(true);
    await project.writeOutside("o.txt", "outside");
    expect(await run(read(), { path: "../outside/o.txt" }, context)).toMatchObject({ refused: true, content: "Paths must stay inside the project folder." });
  });

  it("redacts secrets in file content", async () => {
    await project.write("config.ts", `export const key = "${SECRET}";\n`);
    expect((await run(read(), { path: "config.ts" }, context)).content).toBe('1: export const key = "[redacted]";');
  });
});

describe("list_files", () => {
  const list = (): Tool<object> => createListFilesTool({ deny, ledger });

  beforeEach(async () => {
    await project.write(".gitignore", "*.log\n/tmp/\n");
    await project.write("debug.log", "x");
    await project.write("tmp/x.txt", "x");
    await project.write("node_modules/pkg/index.js", "x");
    await project.write(".git/config", "[core]");
    await project.write("docs/guide.md", "# guide");
    await project.write("docs/.gitignore", "draft.md\n");
    await project.write("docs/draft.md", "draft");
  });

  it("lists recursively with folders ending in '/', skipping .git, node_modules and ignored files, tagging protected ones", async () => {
    const out = await run(list(), {}, context);
    expect(out.content.split("\n")).toEqual([
      ".env  (protected)",
      ".env.example",
      ".gitignore",
      "docs/",
      "docs/.gitignore",
      "docs/guide.md",
      "src/",
      "src/a.ts",
    ]);
  });

  it("filters with a glob relative to the listed folder", async () => {
    expect((await run(list(), { pattern: "**/*.md" }, context)).content).toBe("docs/guide.md");
    expect((await run(list(), { path: "docs", pattern: "*.md" }, context)).content).toBe("docs/guide.md");
    expect((await run(list(), { pattern: "*.rs" }, context)).content).toBe("No files match *.rs.");
  });

  it("lists inside node_modules when asked to", async () => {
    expect((await run(list(), { path: "node_modules" }, context)).content).toBe("node_modules/pkg/\nnode_modules/pkg/index.js");
  });

  it("caps at 500 entries", async () => {
    await Promise.all(Array.from({ length: 520 }, (_, i) => project.write(`many/f${String(i).padStart(3, "0")}.txt`, "")));
    const out = await run(list(), { path: "many" }, context);
    const lines = out.content.split("\n");
    expect(lines).toHaveLength(LIST_MAX_ENTRIES + 1);
    expect(lines[lines.length - 1]).toBe("[+20 more; use a pattern]");
  });

  it("refuses .git and reports a file path", async () => {
    expect(await run(list(), { path: ".git" }, context)).toMatchObject({ refused: true, content: PROTECTED_FILE_RESULT });
    expect(await run(list(), { path: "src/a.ts" }, context)).toMatchObject({ ok: false, content: "src/a.ts is a file; use read_file." });
  });
});

describe("grep", () => {
  const grep = (timeoutMs?: number): Tool<object> => createGrepTool({ deny, ledger, ...(timeoutMs === undefined ? {} : { timeoutMs }) });

  it("returns path:line: text, with include and ignore_case", async () => {
    await project.write("src/b.css", ".A { color: red }\n");
    expect((await run(grep(), { pattern: "const \\w+ = \\d" }, context)).content).toBe(`src/a.ts:1: const a = 1;\nsrc/a.ts:2: const b = 2;${ENV_SKIPPED}`);
    expect((await run(grep(), { pattern: "\\.a", include: "*.css", ignore_case: "true" }, context)).content).toBe("src/b.css:1: .A { color: red }");
    expect((await run(grep(), { pattern: "zzz_none" }, context)).content).toBe(`No matches.${ENV_SKIPPED}`);
  });

  it("falls back to a literal search for an invalid regex", async () => {
    await project.write("weird.txt", "call(a[0]\n");
    const out = await run(grep(), { pattern: "call(a[0]" }, context);
    expect(out.content).toBe(`weird.txt:1: call(a[0]${ENV_SKIPPED}\n[not a valid regular expression; searched for it as plain text]`);
  });

  it("skips denied files and reports the count, and never shows a line that holds a secret", async () => {
    await project.write("notes.md", `token ${SECRET}\ntoken rotation is monthly\n`);
    const out = await run(grep(), { pattern: "TOKEN|token" }, context);
    expect(out.content).not.toContain("notes.md:1:");
    expect(out.content).toContain("notes.md:2: token rotation is monthly");
    expect(out.content).toContain(".env.example:1: TOKEN=");
    expect(out.content).not.toContain(SECRET);
    expect(out.content).toContain("[skipped 1 protected file]");
  });

  it("skips a hard link to a protected file (inode check)", async () => {
    await project.hardLink(project.path(".env"), "innocent.txt");
    const fresh = await createDenyContext(project.root);
    const out = await run(createGrepTool({ deny: fresh, ledger }), { pattern: "TOKEN=" }, context);
    expect(out.content).not.toContain("innocent.txt");
    expect(out.content).toContain("[skipped 2 protected files]");
  });

  it("skips binary files, files over 1 MB and the heavy folders unless path points inside them", async () => {
    await writeFile(project.path("img.bin"), Buffer.concat([Buffer.from("needle"), Buffer.from([0])]));
    await project.write("huge.txt", `needle\n${"x".repeat(GREP_MAX_FILE_BYTES)}`);
    await project.write("dist/out.js", "needle\n");
    await project.write("node_modules/p/i.js", "needle\n");
    expect((await run(grep(), { pattern: "needle" }, context)).content).toBe(`No matches.${ENV_SKIPPED}`);
    expect((await run(grep(), { pattern: "needle", path: "dist" }, context)).content).toBe("dist/out.js:1: needle");
  });

  it("caps at 200 matches", async () => {
    await project.write("many.txt", Array.from({ length: 250 }, () => "hit").join("\n"));
    const out = await run(grep(), { pattern: "hit" }, context);
    const lines = out.content.split("\n");
    expect(lines).toHaveLength(202);
    expect(lines[200]).toBe("[+50 more matches; narrow the pattern]");
  });

  it("terminates a catastrophic pattern in the worker (ReDoS) and stays usable", async () => {
    await project.write("redos.txt", `${"a".repeat(40)}!\n`);
    const started = performance.now();
    const out = await run(grep(300), { pattern: "(a+)+$" }, context);
    expect(performance.now() - started).toBeLessThan(3_000);
    expect(out.ok).toBe(false);
    expect(out.content).toContain("[stopped after 0.3 s: the pattern is too slow; simplify it]");
    expect((await run(grep(300), { pattern: "const a" }, context)).content).toBe(`src/a.ts:1: const a = 1;${ENV_SKIPPED}`);
  });

  it("searches a single file named by path, and refuses a denied one", async () => {
    expect((await run(grep(), { pattern: "export", path: "src/a.ts" }, context)).content).toBe("src/a.ts:3: export { a, b };");
    expect(await run(grep(), { pattern: "TOKEN", path: ".env" }, context)).toMatchObject({ refused: true, content: PROTECTED_FILE_RESULT });
  });

  it("follows a symlinked file only when its realpath is inside and allowed", async () => {
    await project.symlink(project.path("src/a.ts"), "alias.ts");
    await project.symlink(project.path(".env"), "env-link.txt");
    const out = await run(grep(), { pattern: "export|TOKEN=" }, context);
    expect(out.content).toContain("alias.ts:3: export { a, b };");
    expect(out.content).not.toContain("env-link.txt");
    expect(out.content).not.toContain(SECRET);
  });

  it("refuses a pattern longer than 200 characters", async () => {
    const out = await run(grep(), { pattern: "x".repeat(201) }, context);
    expect(out.refused).toBe(true);
    expect(out.content).toMatch(/^Invalid arguments for grep: "pattern"/);
  });

  it("does not hang on an unreadable file", async () => {
    await project.write("locked.txt", "needle\n");
    await chmod(project.path("locked.txt"), 0o000);
    const out = await run(grep(), { pattern: "needle" }, context);
    await chmod(project.path("locked.txt"), 0o600);
    expect(out.ok).toBe(true);
  });

  it("never follows a link pointing out of the project", async () => {
    await project.writeOutside("leak.txt", "needle outside\n");
    await symlink(project.path("../outside/leak.txt"), project.path("leak-link.txt"));
    expect((await run(grep(), { pattern: "needle" }, context)).content).toBe(`No matches.${ENV_SKIPPED}`);
  });
});
