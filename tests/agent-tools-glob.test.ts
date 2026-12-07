/**
 * Glob and .gitignore matching (spec §4.1, §4.7): the in-house matcher semantics, linear time on hostile
 * patterns (model globs and repository .gitignore lines run on the main thread), and patterns that
 * cannot be compiled degrade instead of throwing.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDenyContext, type DenyContext } from "../src/agent/fs/deny.js";
import { createFileLedger, type FileLedger } from "../src/agent/tools/file-ledger.js";
import { MAX_GLOB_WILDCARDS, compileGlob, compilePathPattern } from "../src/agent/tools/glob.js";
import { createGrepTool } from "../src/agent/tools/grep.js";
import { MAX_IGNORE_LINE_CHARS, MAX_IGNORE_WILDCARDS, isIgnored, parseIgnore } from "../src/agent/tools/ignore.js";
import { IGNORE_MAX_BYTES, IGNORE_SKIPPED_NOTE, createListFilesTool } from "../src/agent/tools/list-files.js";
import type { AnswerOrigin, HostToolContext, Tool } from "../src/agent/types.js";
import type { HostExecutor } from "../src/agent/sandbox/types.js";
import { createTempProject, type TempProject } from "./helpers/temp-project.js";
import { fastestRun, HEAVY_TEST_TIMEOUT_MS } from "./helpers/timing.js";

const ORIGIN: AnswerOrigin = { provider: "mock", model: "m" };
const HOSTILE = "*a*a*a*a*a*a*a*a*b";
const LONG_NAME = `${"a".repeat(60)}.txt`;

describe("glob semantics", () => {
  const matches = (pattern: string, path: string): boolean => compileGlob(pattern).matches(path);

  it("matches *, ?, ** and base names", () => {
    expect(matches("*.ts", "src/deep/a.ts")).toBe(true);
    expect(matches("src/*.ts", "src/deep/a.ts")).toBe(false);
    expect(matches("src/**/*.ts", "src/a.ts")).toBe(true);
    expect(matches("src/**/*.ts", "src/x/y/a.ts")).toBe(true);
    expect(matches("src/**", "src/x/y/a.ts")).toBe(true);
    expect(matches("a?c.md", "abc.md")).toBe(true);
    expect(matches("a?c.md", "a/c.md")).toBe(false);
    expect(matches("src/**/**/*.ts", "src/a.ts")).toBe(true);
    expect(matches("**/test/*.ts", "test/a.ts")).toBe(true);
  });

  it("handles classes, braces, escapes and code points", () => {
    expect(matches("[abc].ts", "b.ts")).toBe(true);
    expect(matches("[!abc].ts", "b.ts")).toBe(false);
    expect(matches("[a-c]x", "bx")).toBe(true);
    expect(matches("*.{ts,tsx}", "a.tsx")).toBe(true);
    expect(matches("*.{ts,{md,txt}}", "a.txt")).toBe(true);
    expect(matches("{a,b", "{a,b")).toBe(true);
    expect(matches("\\*.ts", "*.ts")).toBe(true);
    expect(matches("\\*.ts", "a.ts")).toBe(false);
    expect(matches("?.md", "é.md")).toBe(true);
    expect(matches("?.md", "😀.md")).toBe(true);
    expect(matches("[!x]", "/")).toBe(false);
  });

  it("refuses a reversed range instead of throwing; it matches nothing (as git does)", () => {
    expect(() => compileGlob("[z-a]")).not.toThrow();
    expect(compileGlob("[z-a]").valid).toBe(false);
    expect(compileGlob("{a,[z-a]}").valid).toBe(false);
    expect(matches("[z-a]", "m")).toBe(false);
    expect(matches("[z-ab]", "b")).toBe(false);
    expect(compileGlob("[a-z-]").valid).toBe(true);
  });

  it("refuses patterns with more than MAX_GLOB_WILDCARDS * or ** (they match nothing)", () => {
    expect(compileGlob("*a".repeat(MAX_GLOB_WILDCARDS)).valid).toBe(true);
    expect(compileGlob("*a".repeat(MAX_GLOB_WILDCARDS + 1)).valid).toBe(false);
    expect(compileGlob("?".repeat(100)).valid).toBe(true);
  });

  it("runs a hostile pattern in linear time", () => {
    const started = performance.now();
    const pattern = compilePathPattern(HOSTILE, { braces: true });
    for (let i = 0; i < 1_000; i += 1) expect(pattern.test(LONG_NAME)).toBe(false);
    const braces = compilePathPattern("{a,a}".repeat(40), { braces: true });
    expect(braces.test("a".repeat(40))).toBe(true);
    expect(braces.test("a".repeat(41))).toBe(false);
    expect(performance.now() - started).toBeLessThan(1_000);
  });
});

describe(".gitignore lines", () => {
  it("skips an uncompilable or overlong line and keeps the rest", () => {
    const matcher = parseIgnore(`[z-a]\n${"*a".repeat(MAX_GLOB_WILDCARDS + 1)}\n${"x".repeat(2_000)}\n*.log\n`, "");
    expect(matcher.rules).toHaveLength(1);
    expect(isIgnored([matcher], "debug.log", false)).toBe(true);
    expect(isIgnored([matcher], "m", false)).toBe(false);
  });
});

describe(".gitignore wildcard budget", () => {
  it("keeps rules while their * and ** fit in the budget, then skips the star-heavy ones", () => {
    const heavy = `${"*a".repeat(MAX_GLOB_WILDCARDS)}b`;
    const text = [...Array.from({ length: 100 }, () => heavy), "*.log", "plain.txt"].join("\n");
    const matcher = parseIgnore(text, "");
    expect(matcher.wildcards).toBeLessThanOrEqual(MAX_IGNORE_WILDCARDS);
    expect(matcher.rules).toHaveLength(MAX_IGNORE_WILDCARDS / MAX_GLOB_WILDCARDS + 1);
    expect(isIgnored([matcher], "plain.txt", false)).toBe(true);
    expect(parseIgnore(text, "", 0).rules).toHaveLength(1);
    expect(matcher.skipped).toBe(100 - MAX_IGNORE_WILDCARDS / MAX_GLOB_WILDCARDS + 1);
  });

  it("counts the rules it skips: past the budget or too long, never a comment or an invalid range", () => {
    expect(parseIgnore(`${"x".repeat(MAX_IGNORE_LINE_CHARS + 1)}\n*.tmp\n`, "").skipped).toBe(1);
    expect(parseIgnore("# note\n\n[z-a]\n*.tmp\n", "").skipped).toBe(0);
  });
});

describe("list_files and grep with hostile patterns", () => {
  let project: TempProject;
  let deny: DenyContext;
  let ledger: FileLedger;
  let context: HostToolContext;

  async function run<A>(tool: Tool<A>, raw: unknown): Promise<{ readonly content: string; readonly ok: boolean }> {
    const parsed = tool.parse(raw);
    if (!parsed.ok) return { content: parsed.error, ok: false };
    const prepared = await tool.prepare(parsed.args, context, ORIGIN);
    if (prepared.refusal !== undefined) return { content: prepared.refusal, ok: false };
    const result = await tool.execute(prepared.args, context);
    return { content: result.content, ok: result.ok };
  }

  beforeEach(async () => {
    const files = Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`many/${"a".repeat(60)}${i}.txt`, "hit\n"]));
    project = await createTempProject({ ...files, ".gitignore": `${HOSTILE}\n[z-a]\n`, "src/z-a.ts": "hit\n" });
    deny = await createDenyContext(project.root);
    ledger = createFileLedger();
    const executor: HostExecutor = { kind: "host", root: project.root, shellLabel: "/bin/bash", run: () => Promise.reject(new Error("no commands")) };
    context = { root: project.root, signal: new AbortController().signal, mode: "auto-edit", outBudgetChars: 40_000, redactor: { redact: (t) => t, redactCommandOutput: (t) => t, longestSecret: 0 }, executor };
  });

  afterEach(async () => {
    await project.cleanup();
  });

  it("finish list_files in under 1 s with a hostile .gitignore line and long names", async () => {
    const started = performance.now();
    const out = await run(createListFilesTool({ deny, ledger }), { pattern: HOSTILE });
    expect(out).toEqual({ ok: true, content: `No files match ${HOSTILE}.` });
    const all = await run(createListFilesTool({ deny, ledger }), {});
    expect(all.content.split("\n")).toContain("src/z-a.ts");
    expect(performance.now() - started).toBeLessThan(1_000);
  });

  it("each finish in under 1 s with a 250 KB .gitignore of star-heavy lines, nested ones included", async () => {
    const heavy = `${"*a".repeat(MAX_GLOB_WILDCARDS)}b`;
    const big = `${Array.from({ length: Math.floor(250_000 / (heavy.length + 1)) }, () => heavy).join("\n")}\n`;
    await project.write(".gitignore", big);
    await project.write("many/.gitignore", big);
    await project.write("many/deeper/.gitignore", big);
    // Each call has its own 1 s bound: a backtracking matcher took 13 s or more per entry here. CPU time,
    // the fastest of up to three runs, so a busy machine's queue for a core is not a failure (helpers/timing.ts).
    const list = await fastestRun(() => run(createListFilesTool({ deny, ledger }), {}), 1_000);
    const grep = await fastestRun(() => run(createGrepTool({ deny, ledger }), { pattern: "^hit$", include: "*.ts" }), 1_000);
    expect({ list: list.ms < 1_000, grep: grep.ms < 1_000 }).toEqual({ list: true, grep: true });
    expect(list.result.content.split("\n")).toContain("src/z-a.ts");
    expect(grep.result.content).toBe(`src/z-a.ts:1: hit\n${IGNORE_SKIPPED_NOTE}`);
  }, HEAVY_TEST_TIMEOUT_MS);

  it("say so when .gitignore rules were skipped, so a padded file cannot switch off later rules silently", async () => {
    const padded = [...Array.from({ length: MAX_IGNORE_WILDCARDS + 1 }, (_, i) => `*x${i}`), "*.secret"].join("\n");
    await project.write("pad/.gitignore", `${padded}\n`);
    await project.write("pad/db.secret", "password=hunter2-local\n");
    const list = await run(createListFilesTool({ deny, ledger }), { path: "pad" });
    expect(list.content.split("\n")).toEqual(expect.arrayContaining(["pad/db.secret", IGNORE_SKIPPED_NOTE]));
    const grep = await run(createGrepTool({ deny, ledger }), { pattern: "hunter2", path: "pad" });
    expect(grep.content).toBe(`pad/db.secret:1: password=hunter2-local\n${IGNORE_SKIPPED_NOTE}`);
    const none = await run(createListFilesTool({ deny, ledger }), { path: "pad", pattern: "*.nothing" });
    expect(none.content).toBe(`No files match *.nothing.\n${IGNORE_SKIPPED_NOTE}`);
  });

  it("say so when a .gitignore is too large to read", async () => {
    await project.write("many/.gitignore", `${"#".repeat(IGNORE_MAX_BYTES)}\n*.txt\n`);
    expect((await run(createListFilesTool({ deny, ledger }), { path: "many" })).content.split("\n")).toContain(IGNORE_SKIPPED_NOTE);
    await project.write("many/.gitignore", "*.txt\n");
    expect((await run(createListFilesTool({ deny, ledger }), { path: "many" })).content).not.toContain(IGNORE_SKIPPED_NOTE);
  });

  it("answer a reversed class with a message instead of rejecting (the .gitignore line is skipped)", async () => {
    const list = await run(createListFilesTool({ deny, ledger }), { pattern: "[z-a]" });
    expect(list.ok).toBe(false);
    expect(list.content).toMatch(/^Invalid pattern \[z-a\]: /);
    expect((await run(createGrepTool({ deny, ledger }), { pattern: "hit", include: "[z-a]*" })).content).toMatch(/^Invalid pattern/);
    expect((await run(createGrepTool({ deny, ledger }), { pattern: "^hit$", include: "*.ts" })).content).toBe("src/z-a.ts:1: hit");
  });

  it("answer a refused pattern with a message for the model", async () => {
    const tooMany = "*a".repeat(MAX_GLOB_WILDCARDS + 1);
    const list = await run(createListFilesTool({ deny, ledger }), { pattern: tooMany });
    expect(list.ok).toBe(false);
    expect(list.content).toMatch(/^Invalid pattern/);
    expect((await run(createGrepTool({ deny, ledger }), { pattern: "hit", include: tooMany })).content).toMatch(/^Invalid pattern/);
  });
});
