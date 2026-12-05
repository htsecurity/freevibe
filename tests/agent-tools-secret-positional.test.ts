/**
 * Round-2 attack chains against the §4.6 secret-line rule (decisions.md, 2026-12-04): edit_file matches
 * the redacted view, so hidden text is never matched, and a line that holds it is read-only. Chains (a),
 * (b) and (c) are the round-2 reviewer's; tests/agent-tools-secret-lines.test.ts has the invariants.
 */
import { readFile } from "node:fs/promises";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDenyContext, type DenyContext } from "../src/agent/fs/deny.js";
import { REDACTED, redactWith } from "../src/agent/fs/secret-set.js";
import { createEditFileTool } from "../src/agent/tools/edit-file.js";
import { createFileLedger, type FileLedger } from "../src/agent/tools/file-ledger.js";
import { createReadFileTool, guardGaps } from "../src/agent/tools/read-file.js";
import { SECRET_LINE_REFUSAL, createWriteFileTool } from "../src/agent/tools/write-file.js";
import type { AnswerOrigin, HostToolContext, Redactor, Tool, ToolContext } from "../src/agent/types.js";
import type { HostExecutor } from "../src/agent/sandbox/types.js";
import { fakeSandboxExecutor } from "./helpers/fake-sandbox-executor.js";
import { createTempProject, type TempProject } from "./helpers/temp-project.js";

const ORIGIN: AnswerOrigin = { provider: "mock", model: "m" };
const literalRedactor = (literals: readonly string[]): Redactor => ({
  redact: (text) => redactWith(text, literals),
  redactCommandOutput: (text) => redactWith(text, literals),
  longestSecret: Math.max(0, ...literals.map((literal) => literal.length)),
});
const REAL = literalRedactor([]);
const SK = "sk-abcdefghijklmnopqrstuvwxyz0123456789ABCD";
/** A 12-character global literal: MIN_GLOBAL_SECRET is 8, so it is in scope. */
const TOK = "tok_a1b2c3d4";
const AKIA = "AKIA0000000000000000";
const CONFIG = `const a = 1;\nconst key = "${SK}";\nconst b = 2;\n`;
const NOT_FOUND = "old_string was not found in the file.";

let project: TempProject;
let deny: DenyContext;
let ledger: FileLedger;
let context: ToolContext;

function hostContext(root: string, redactor: Redactor = REAL, mode: HostToolContext["mode"] = "auto-edit"): HostToolContext {
  const executor: HostExecutor = { kind: "host", root, shellLabel: "/bin/bash", run: () => Promise.reject(new Error("no commands")) };
  return { root, signal: new AbortController().signal, mode, outBudgetChars: 40_000, redactor, executor };
}

function sandboxContext(root: string): ToolContext {
  const sandbox = fakeSandboxExecutor({ root, projectRoot: root });
  return { root, signal: new AbortController().signal, mode: "ask", outBudgetChars: 40_000, redactor: REAL, executor: sandbox.executor };
}

interface Outcome {
  readonly content: string;
  readonly ok: boolean;
}

async function run(tool: Tool<unknown>, raw: unknown): Promise<Outcome> {
  const parsed = tool.parse(raw);
  if (!parsed.ok) return { content: parsed.error, ok: false };
  const prepared = await tool.prepare(parsed.args, context, ORIGIN);
  if (prepared.refusal !== undefined) return { content: prepared.refusal, ok: false };
  const result = await tool.execute(prepared.args, context);
  return { content: result.content, ok: result.ok };
}

const readTool = (): Tool<unknown> => createReadFileTool({ deny, ledger }) as Tool<unknown>;
const editTool = (): Tool<unknown> => createEditFileTool({ deny, ledger }) as Tool<unknown>;
const writeTool = (): Tool<unknown> => createWriteFileTool({ deny, ledger }) as Tool<unknown>;
const onDisk = (rel: string): Promise<string> => readFile(project.path(rel), "utf8");
const edit = (path: string, oldString: string, newString: string, replaceAll = false): Promise<Outcome> =>
  run(editTool(), { path, old_string: oldString, new_string: newString, replace_all: replaceAll });
/** read_file's lines without their `N: ` prefixes. */
const shownLines = async (path: string): Promise<string[]> =>
  (await run(readTool(), { path })).content.split("\n").map((line) => line.replace(/^\d+: /, ""));

beforeEach(async () => {
  project = await createTempProject({ "config.ts": CONFIG });
  deny = await createDenyContext(project.root);
  ledger = createFileLedger();
  context = hostContext(project.root);
});

afterEach(async () => {
  await project.cleanup();
});

describe("guardGaps", () => {
  it("covers every place a hidden stretch can be when the shown text between two of them also occurs inside one", () => {
    const text = `const t = "${TOK}1${AKIA}";`;
    const redacted = literalRedactor([TOK]).redact(text);
    expect(redacted).toBe(`const t = "${REDACTED}1${REDACTED}";`);
    const gaps = guardGaps(text, redacted) ?? [];
    const start = text.indexOf(TOK);
    const covered = (index: number): boolean => gaps.some((gap) => gap.start <= index && index < gap.end);
    for (let i = start; i < start + TOK.length; i += 1) expect(covered(i)).toBe(true);
    for (let i = text.indexOf(AKIA); i < text.indexOf(AKIA) + AKIA.length; i += 1) expect(covered(i)).toBe(true);
    expect(covered(0)).toBe(false);
  });

  it("is the exact gap list when the segments can be placed one way only, and undefined when they cannot", () => {
    const text = `const a = 1;\nconst key = "${SK}";\n`;
    const start = text.indexOf(SK);
    expect(guardGaps(text, REAL.redact(text))).toEqual([{ start, end: start + SK.length }]);
    expect(guardGaps("plain", "plain")).toEqual([]);
    expect(guardGaps("abc", `x${REDACTED}c`)).toBeUndefined();
  });
});

describe("(a) a short global literal cannot be split in one call", () => {
  it("answers 'not found' for replace_all '1' -> '1 ' and keeps the token on disk", async () => {
    context = hostContext(project.root, literalRedactor([TOK]));
    await project.write("t.ts", `const t = "${TOK}";\n`);
    await run(readTool(), { path: "t.ts" });
    const out = await edit("t.ts", "1", "1 ", true);
    expect(out.ok).toBe(false);
    expect(out.content).toContain(NOT_FOUND);
    expect(await onDisk("t.ts")).toBe(`const t = "${TOK}";\n`);
    expect((await shownLines("t.ts"))[0]).toBe(`const t = "${REDACTED}";`);
  });

  it("also when shown text glued after the token occurs inside it (ambiguous placement)", async () => {
    context = hostContext(project.root, literalRedactor([TOK]));
    await run(readTool(), { path: "config.ts" });
    expect((await edit("config.ts", "const b = 2;", "const b = 3;")).ok).toBe(true);
    await project.write("t.ts", `const t = "${TOK}1${AKIA}";\n`);
    await run(readTool(), { path: "t.ts" });
    expect((await edit("t.ts", '";', `1${AKIA}";`)).content).toBe(SECRET_LINE_REFUSAL);
    const out = await edit("t.ts", "1", "1 ", true);
    expect(out.content).toBe(SECRET_LINE_REFUSAL);
    expect(await onDisk("t.ts")).toContain(TOK);
    expect((await shownLines("t.ts")).join("\n")).not.toContain("b2c3d4");
  });
});

describe("(b) a blind replace_all chain leaves an sk- key untouched", () => {
  for (const kind of ["host", "sandbox"] as const) {
    it(`inserts '_' after every character but s and k, then turns '_' into ' ' (${kind})`, async () => {
      if (kind === "sandbox") context = sandboxContext(project.root);
      await run(readTool(), { path: "config.ts" });
      for (const char of [..."abcdefghijlmnopqrtuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-"]) {
        const out = await edit("config.ts", char, `${char}_`, true);
        if (!out.ok) expect(out.content.startsWith(NOT_FOUND) || out.content === SECRET_LINE_REFUSAL).toBe(true);
      }
      await edit("config.ts", "_", " ", true);
      expect(await onDisk("config.ts")).toContain(`"${SK}"`);
      const shown = (await shownLines("config.ts")).join("\n");
      expect(shown.replace(/ /g, "")).not.toContain(SK.slice(3, 11));
      expect(shown).toContain(REDACTED);
    });
  }
});

describe("(c) wrapping a key in a PEM block does not open it to edits", () => {
  it("cannot split the key or break the PEM header once the key is hidden by the PEM rule", async () => {
    await run(readTool(), { path: "config.ts" });
    const tries: Outcome[] = [];
    let lines = await shownLines("config.ts");
    const [prefix = "", suffix = ""] = (lines[1] ?? "").split(REDACTED);
    tries.push(await edit("config.ts", `${suffix}\n${lines[2] ?? ""}`, `\n-----END PRIVATE KEY-----${suffix}\n${lines[2] ?? ""}`));
    lines = await shownLines("config.ts");
    tries.push(await edit("config.ts", `${lines[0] ?? ""}\n${prefix}`, `${lines[0] ?? ""}\n${prefix}-----BEGIN PRIVATE KEY-----\n`));
    for (const char of [..."sk", ..."abcdefghij0123456789-"]) tries.push(await edit("config.ts", char, `${char}_`, true));
    tries.push(await edit("config.ts", "_", AKIA, true));
    const header = await edit("config.ts", "-----BEGIN PRIVATE KEY-----", "-----BEGIN PRIVATE KEX-----");
    expect(header.content).toContain(NOT_FOUND);
    expect(tries.every((out) => out.ok || out.content.startsWith(NOT_FOUND) || out.content === SECRET_LINE_REFUSAL)).toBe(true);
    expect(await onDisk("config.ts")).toContain(SK);
    const leaked = (await shownLines("config.ts")).join("").split(REDACTED).join("");
    expect(leaked).not.toContain(SK.slice(3, 11));
  });
});

describe("hidden text is never matched", () => {
  it("gives a right and a wrong guess at a key's first character the same answer", async () => {
    await run(readTool(), { path: "config.ts" });
    const right = await edit("config.ts", '"sk-a', '"s k-a');
    const wrong = await edit("config.ts", '"sk-b', '"s k-b');
    expect(right.ok).toBe(false);
    expect(right.content).toBe(wrong.content);
    expect(await onDisk("config.ts")).toBe(CONFIG);
  });

  it("applies an edit once when old_string also occurs inside a key (no 'matches 2 places')", async () => {
    await project.write("two.ts", `const key = "${SK}";\nconst alphabet = "abcdefghijklmnop";\n`);
    await run(readTool(), { path: "two.ts" });
    const out = await edit("two.ts", "abcdefghijklmnop", "qrs");
    expect(out.ok).toBe(true);
    expect(out.content).toMatch(/^Edited two\.ts lines 2–2/);
    expect(await onDisk("two.ts")).toBe(`const key = "${SK}";\nconst alphabet = "qrs";\n`);
  });

  it("refuses a replace_all with any occurrence on a secret line, the marker's letters included", async () => {
    await run(readTool(), { path: "config.ts" });
    const out = await edit("config.ts", "e", "E", true);
    expect(out.content).toBe(SECRET_LINE_REFUSAL);
    expect(await onDisk("config.ts")).toBe(CONFIG);
  });
});

describe("hidden text is never matched, in every stage and view", () => {
  const guesses = async (right: string, wrong: string): Promise<void> => {
    await run(readTool(), { path: "config.ts" });
    const a = await edit("config.ts", right, "zz");
    const b = await edit("config.ts", wrong, "zz");
    expect(a.ok).toBe(false);
    expect(a.content.startsWith(NOT_FOUND)).toBe(true);
    expect(a.content).toBe(b.content);
    expect(await onDisk("config.ts")).toBe(CONFIG);
  };

  it("normalized stage (curly quote)", () => guesses("\u201csk-a", "\u201csk-b"));
  it("trailing-whitespace stage", () => guesses("sk-abc   ", "sk-abX   "));
  it("'N: ' prefix retry", () => guesses('2: const key = "sk-a', '2: const key = "sk-b'));

  it("matches on the LF view of a file with a BOM and CRLF line breaks", async () => {
    const text = `\uFEFFconst a = 1;\r\nconst key = "${SK}";\r\nconst b = 2;\r\n`;
    await project.write("crlf.ts", text);
    await run(readTool(), { path: "crlf.ts" });
    const out = await edit("crlf.ts", "sk", "s k", true);
    expect(out.content.startsWith(NOT_FOUND)).toBe(true);
    expect((await edit("crlf.ts", "const b = 2;", "const b = 3;")).ok).toBe(true);
    expect(await onDisk("crlf.ts")).toBe(text.replace("const b = 2;", "const b = 3;"));
  });

  it("shows the whole file as hidden when the redactor's output cannot be placed", async () => {
    context = hostContext(project.root, { redact: (text) => (text.includes(SK) ? `garbage${REDACTED}` : text), redactCommandOutput: (text) => text, longestSecret: 0 });
    await run(readTool(), { path: "config.ts" });
    const out = await edit("config.ts", "const b = 2;", "const b = 3;");
    expect(out.content.startsWith(NOT_FOUND)).toBe(true);
    expect(await onDisk("config.ts")).toBe(CONFIG);
  });

  it("treats a line with a literal [redacted] as a secret line, with or without a secret elsewhere", async () => {
    await project.write("both.ts", `// shown as ${REDACTED} in logs\nconst key = "${SK}";\n`);
    await run(readTool(), { path: "both.ts" });
    expect((await edit("both.ts", `as ${REDACTED} in`, "as hidden in")).content).toBe(SECRET_LINE_REFUSAL);
    await project.write("plain.ts", `// shown as ${REDACTED} in logs\n`);
    await run(readTool(), { path: "plain.ts" });
    expect((await edit("plain.ts", `as ${REDACTED} in`, "as hidden in")).content).toBe(SECRET_LINE_REFUSAL);
    expect((await edit("plain.ts", `// shown as ${REDACTED} in logs\n`, "// gone\n")).ok).toBe(true);
  });
});

describe("write_file append keeps every secret line as it shows", () => {
  /** Hides `s3cr3t-v4lu3`, but only `s3cr3t` once the file ends with `#reveal`: 6 shown characters. */
  const PARTIAL = "s3cr3t-v4lu3";
  const partial: Redactor = {
    redact: (text) => text.replaceAll(PARTIAL, text.endsWith("#reveal\n") ? `${REDACTED}-v4lu3` : REDACTED),
    redactCommandOutput: (text) => text,
    longestSecret: PARTIAL.length,
  };

  it("refuses an append after which part of a secret line shows, even under 8 characters", async () => {
    context = hostContext(project.root, partial);
    await project.write("p.ts", `const p = "${PARTIAL}";\n`);
    await run(readTool(), { path: "p.ts" });
    const out = await run(writeTool(), { path: "p.ts", content: "#reveal\n", append: true });
    expect(out).toEqual({ ok: false, content: SECRET_LINE_REFUSAL });
    expect(await onDisk("p.ts")).toBe(`const p = "${PARTIAL}";\n`);
  });

  it("allows an append that keeps it hidden", async () => {
    context = hostContext(project.root, partial);
    await project.write("p.ts", `const p = "${PARTIAL}";\n`);
    await run(readTool(), { path: "p.ts" });
    expect((await run(writeTool(), { path: "p.ts", content: "const q = 1;\n", append: true })).ok).toBe(true);
  });
});
