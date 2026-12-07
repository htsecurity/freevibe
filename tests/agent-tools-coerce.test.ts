/**
 * Pure tool helpers (spec §4.2 coercion, §4.7 truncation per W, the `.gitignore` subset and globs).
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { coerceArgs, coerceToolName, parseToolArgs, repairJson, type ToolArgSpec } from "../src/agent/tools/coerce.js";
import { compileGlob } from "../src/agent/tools/glob.js";
import { isIgnored, parseIgnore } from "../src/agent/tools/ignore.js";
import {
  MAX_OUT_BUDGET_CHARS,
  MIN_OUT_BUDGET_CHARS,
  cutLine,
  outBudgetChars,
  truncateCommandOutput,
} from "../src/agent/tools/truncate.js";

describe("coerceToolName (§4.2 table)", () => {
  const table: ReadonlyArray<readonly [string, string | undefined]> = [
    ["read_file", "read_file"],
    ["  READ_FILE ", "read_file"],
    ["functions.read_file", "read_file"],
    ["read", "read_file"],
    ["write", "write_file"],
    ["edit", "edit_file"],
    ["str_replace", "edit_file"],
    ["ls", "list_files"],
    ["list", "list_files"],
    ["glob", "list_files"],
    ["list_directory", "list_files"],
    ["search", "grep"],
    ["grep_search", "grep"],
    ["map", "project_map"],
    ["repo_map", "project_map"],
    ["bash", "run_command"],
    ["shell", "run_command"],
    ["exec", "run_command"],
    ["execute", "run_command"],
    ["run_shell_command", "run_command"],
    ["functions.bash", "run_command"],
    ["delete_everything", undefined],
    ["constructor", undefined],
    ["__proto__", undefined],
  ];
  it.each(table)("%s → %s", (raw, expected) => {
    expect(coerceToolName(raw)).toBe(expected);
  });
});

const READ_SPEC: ToolArgSpec = {
  tool: "read_file",
  fields: { path: "string", offset: "integer", limit: "integer" },
  repairable: true,
  expected: "{path: string, offset?: integer, limit?: integer}",
  example: '{"path":"src/index.ts"}',
};
const readSchema = z.object({ path: z.string().min(1), offset: z.number().int().optional(), limit: z.number().int().optional() });

const EDIT_SPEC: ToolArgSpec = {
  tool: "edit_file",
  fields: { path: "string", old_string: "string", new_string: "string", replace_all: "boolean" },
  repairable: false,
  expected: "{path: string, old_string: string, new_string: string, replace_all?: boolean}",
  example: "{}",
};
const editSchema = z.object({ path: z.string(), old_string: z.string(), new_string: z.string(), replace_all: z.boolean().optional() });

describe("argument coercion (§4.2)", () => {
  it.each(["file_path", "filePath", "filename", "file"])("%s → path", (alias) => {
    expect(parseToolArgs(READ_SPEC, readSchema, JSON.stringify({ [alias]: "a.ts" }))).toEqual({ ok: true, args: { path: "a.ts" } });
  });

  it("maps old_*/new_* aliases, replaceAll and ignoreCase", () => {
    const raw = { file_path: "a.ts", old_str: "x", newString: "y", replaceAll: "true" };
    expect(parseToolArgs(EDIT_SPEC, editSchema, raw)).toEqual({ ok: true, args: { path: "a.ts", old_string: "x", new_string: "y", replace_all: true } });
    for (const [oldKey, newKey] of [["oldString", "new_str"], ["old_text", "new_text"], ["old", "new"]] as const) {
      expect(parseToolArgs(EDIT_SPEC, editSchema, { path: "a", [oldKey]: "1", [newKey]: "2" })).toMatchObject({ ok: true, args: { old_string: "1", new_string: "2" } });
    }
    expect(coerceArgs({ ignoreCase: "false" }, { ignore_case: "boolean" })).toEqual({ ignore_case: false });
    expect(coerceArgs({ cmd: "ls", commandLine: "pwd" }, { command: "string" })).toEqual({ command: "ls", commandLine: "pwd" });
  });

  it.each(["text", "contents", "data"])("%s → content", (alias) => {
    expect(coerceArgs({ [alias]: "hi" }, { content: "string" })).toEqual({ content: "hi" });
  });

  it("never renames onto a field the tool lacks or one already given", () => {
    expect(coerceArgs({ text: "x" }, { pattern: "string" })).toEqual({ text: "x" });
    expect(coerceArgs({ path: "real.ts", file: "other.ts" }, { path: "string" })).toEqual({ path: "real.ts", file: "other.ts" });
  });

  it("converts stringified integers and booleans, drops null, accepts objects and empty strings", () => {
    expect(parseToolArgs(READ_SPEC, readSchema, '{"path":"a.ts","offset":"20","limit":null}')).toEqual({ ok: true, args: { path: "a.ts", offset: 20 } });
    expect(parseToolArgs(READ_SPEC, readSchema, { path: "a.ts", limit: " 5 " })).toEqual({ ok: true, args: { path: "a.ts", limit: 5 } });
    expect(coerceArgs({ append: "TRUE" }, { append: "boolean" })).toEqual({ append: true });
    expect(coerceArgs({ offset: "1.5" }, { offset: "integer" })).toEqual({ offset: "1.5" });
    const listSchema = z.object({ path: z.string().optional() });
    const listSpec: ToolArgSpec = { ...READ_SPEC, tool: "list_files", fields: { path: "string" } };
    expect(parseToolArgs(listSpec, listSchema, "")).toEqual({ ok: true, args: {} });
    expect(parseToolArgs(listSpec, listSchema, undefined)).toEqual({ ok: true, args: {} });
  });

  it("parses double-encoded JSON once more", () => {
    const twice = JSON.stringify(JSON.stringify({ path: "a.ts" }));
    expect(parseToolArgs(READ_SPEC, readSchema, twice)).toEqual({ ok: true, args: { path: "a.ts" } });
  });

  it("repairs broken JSON for read tools only", () => {
    expect(repairJson('{"path": "src/a.ts')).toBe('{"path": "src/a.ts"}');
    expect(repairJson('{"a": [1, 2')).toBe('{"a": [1, 2]}');
    expect(repairJson('{"a": "x", ')).toBe('{"a": "x"}');
    expect(parseToolArgs(READ_SPEC, readSchema, '{"path": "src/a.ts", "limit": 3')).toEqual({ ok: true, args: { path: "src/a.ts", limit: 3 } });
    const broken = parseToolArgs(EDIT_SPEC, editSchema, '{"path": "a.ts", "old_string": "x');
    expect(broken.ok).toBe(false);
  });

  it("reports invalid arguments with the issue, the compact schema and an example", () => {
    const missing = parseToolArgs(READ_SPEC, readSchema, "{}");
    expect(missing).toEqual({
      ok: false,
      error: 'Invalid arguments for read_file: missing "path". Expected: {path: string, offset?: integer, limit?: integer}. Example: {"path":"src/index.ts"}',
    });
    const wrong = parseToolArgs(READ_SPEC, readSchema, { path: "a", offset: "first" });
    expect(wrong.ok ? "" : wrong.error).toMatch(/^Invalid arguments for read_file: "offset": .+\. Expected: /);
    const notObject = parseToolArgs(READ_SPEC, readSchema, "[1,2]");
    expect(notObject.ok ? "" : notObject.error).toContain("arguments must be a JSON object");
  });
});

describe("outBudgetChars (§4.7, per W)", () => {
  it("assumes 32k when W is unknown", () => {
    // 0.25 × (32768 − 3000 − 8192) × 4 = 21576
    expect(outBudgetChars({ baselineTokens: 3_000 })).toBe(21_576);
  });

  it("clamps to 2,000 and 40,000", () => {
    expect(outBudgetChars({ windowTokens: 4_096, baselineTokens: 2_500 })).toBe(MIN_OUT_BUDGET_CHARS);
    expect(outBudgetChars({ windowTokens: 1_000_000, baselineTokens: 3_000 })).toBe(MAX_OUT_BUDGET_CHARS);
  });

  it("follows W between the clamps", () => {
    // W 16384: R = 4096; 0.25 × (16384 − 3000 − 4096) × 4 = 9288
    expect(outBudgetChars({ windowTokens: 16_384, baselineTokens: 3_000 })).toBe(9_288);
    expect(outBudgetChars({ windowTokens: 16_384, baselineTokens: 3_000, reserveTokens: 1_024 })).toBe(12_360);
  });
});

describe("truncation shapes (§4.7)", () => {
  it("cuts long lines with an ellipsis and never splits a surrogate pair", () => {
    expect(cutLine("abcdef", 4)).toBe("abc…");
    expect(cutLine("abc", 4)).toBe("abc");
    expect(cutLine("ab😀cd", 4)).toBe("ab…");
  });

  it("keeps the first 30% and last 70% of command output", () => {
    const lines = Array.from({ length: 1_000 }, (_, i) => `line ${i}`);
    const out = truncateCommandOutput(lines.join("\n"), 2_000);
    expect(out.length).toBeLessThanOrEqual(2_100);
    expect(out.startsWith("line 0\n")).toBe(true);
    expect(out.endsWith("line 999")).toBe(true);
    expect(out).toMatch(/\[… \d+ lines omitted …\]/);
  });

  it("collapses progress lines and strips terminal sequences", () => {
    expect(truncateCommandOutput("10%\r50%\r100%\ndone\x1b[31m red\x1b[0m", 2_000)).toBe("100%\ndone red");
  });
});

describe("globs", () => {
  it("matches a pattern with a slash against the whole path, ** across folders", () => {
    const glob = compileGlob("src/**/*.ts");
    expect(glob.matches("src/a.ts")).toBe(true);
    expect(glob.matches("src/x/y/a.ts")).toBe(true);
    expect(glob.matches("lib/a.ts")).toBe(false);
    expect(glob.matches("src/a.tsx")).toBe(false);
  });

  it("matches a pattern without a slash against the base name", () => {
    const glob = compileGlob("*.css");
    expect(glob.matches("a/b/site.css")).toBe(true);
    expect(glob.matches("a/b/site.scss")).toBe(false);
  });

  it("supports ?, classes, braces and escapes", () => {
    expect(compileGlob("file?.{js,ts}").matches("x/file1.ts")).toBe(true);
    expect(compileGlob("file?.{js,ts}").matches("file12.ts")).toBe(false);
    expect(compileGlob("[!a]*.md").matches("readme.md")).toBe(true);
    expect(compileGlob("[!a]*.md").matches("about.md")).toBe(false);
    expect(compileGlob("\\*.md").matches("*.md")).toBe(true);
    expect(compileGlob("\\*.md").matches("a.md")).toBe(false);
    expect(compileGlob("a+b(c).txt").matches("a+b(c).txt")).toBe(true);
  });
});

describe(".gitignore subset", () => {
  const root = parseIgnore(
    ["# comment", "", "node_modules/", "*.log", "!keep.log", "/build", "docs/*.tmp", "secret\\ ", "\\#hash", "out/**", "**/cache"].join("\n"),
    "",
  );

  it.each([
    ["node_modules", true, true],
    ["node_modules", false, false],
    ["pkg/node_modules", true, true],
    ["a/debug.log", false, true],
    ["a/keep.log", false, false],
    ["build", true, true],
    ["sub/build", true, false],
    ["docs/x.tmp", false, true],
    ["docs/deep/x.tmp", false, false],
    ["secret ", false, true],
    ["#hash", false, true],
    ["out/a/b.js", false, true],
    ["x/y/cache", true, true],
    ["src/index.ts", false, false],
  ] as const)("%s (dir=%s) ignored=%s", (rel, isDir, expected) => {
    expect(isIgnored([root], rel, isDir)).toBe(expected);
  });

  it("ignores everything inside an ignored folder, even with a later negation", () => {
    const matchers = [parseIgnore("logs/\n!logs/keep.txt\n", "")];
    expect(isIgnored(matchers, "logs/keep.txt", false)).toBe(true);
  });

  it("applies a nested .gitignore relative to its own folder, after the root one", () => {
    const matchers = [parseIgnore("*.gen.ts\n", ""), parseIgnore("/local.txt\n!keep.gen.ts\n", "pkg")];
    expect(isIgnored(matchers, "pkg/local.txt", false)).toBe(true);
    expect(isIgnored(matchers, "local.txt", false)).toBe(false);
    expect(isIgnored(matchers, "pkg/sub/local.txt", false)).toBe(false);
    expect(isIgnored(matchers, "pkg/keep.gen.ts", false)).toBe(false);
    expect(isIgnored(matchers, "other/keep.gen.ts", false)).toBe(true);
  });

  it("handles CRLF files", () => {
    expect(isIgnored([parseIgnore("*.bak\r\n", "")], "a.bak", false)).toBe(true);
  });
});
