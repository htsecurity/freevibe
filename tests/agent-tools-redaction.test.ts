/**
 * The global redaction set reaches every file-tool output (spec §4.6, ToolResult "already redacted and
 * truncated"), with the real pattern rules: a multi-line PEM block in a file that is not denied by name,
 * an `sk-` key on a line the model copied as "[redacted]", minified files, and true line numbers.
 */
import { readFile } from "node:fs/promises";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDenyContext, type DenyContext } from "../src/agent/fs/deny.js";
import { REDACTED, redactWith } from "../src/agent/fs/secret-set.js";
import { createEditFileTool } from "../src/agent/tools/edit-file.js";
import { ALREADY_APPLIED } from "../src/agent/tools/edit-match.js";
import { createFileLedger, type FileLedger } from "../src/agent/tools/file-ledger.js";
import { createGrepTool } from "../src/agent/tools/grep.js";
import { createReadFileTool, redactedLines } from "../src/agent/tools/read-file.js";
import { SECRET_LINE_REFUSAL, SECRET_OVERWRITE_REFUSAL, createWriteFileTool } from "../src/agent/tools/write-file.js";
import type { AnswerOrigin, HostToolContext, Redactor, Tool, ToolContext } from "../src/agent/types.js";
import type { HostExecutor } from "../src/agent/sandbox/types.js";
import { fakeSandboxExecutor } from "./helpers/fake-sandbox-executor.js";
import { createTempProject, type TempProject } from "./helpers/temp-project.js";

const ORIGIN: AnswerOrigin = { provider: "mock", model: "m" };
const REAL: Redactor = { redact: (text) => redactWith(text, []), redactCommandOutput: (text) => redactWith(text, []), longestSecret: 0 };
const SK = "sk-abcdefghijklmnopqrstuvwxyz0123456789ABCD";
const PEM_BODY = [
  "MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7VJTUt9Us8cKj",
  "MzEfYyjiWA4R4/M2bS1GB4t7NXp98C3SC6dVMvDuictGeurT8jNbvJZHtCSuYEvu",
  "NMoSfm76oqFvAp8Gy0iz5sxjZmSnXyCdPEovGhLa0VzMaQ8s+CLOyS56YyCFGeJZ",
];
const PEM = ["-----BEGIN PRIVATE KEY-----", ...PEM_BODY, "-----END PRIVATE KEY-----"].join("\n");
/** config/jwt.ts: the key's body is on lines 4–6, `marker` on line 9. */
const JWT_FILE = `// signing key\nexport const key = \`\n${PEM}\n\`;\nexport const marker = 1;\n`;

let project: TempProject;
let deny: DenyContext;
let ledger: FileLedger;
let context: ToolContext;

function hostContext(root: string, outBudgetChars = 40_000, mode: HostToolContext["mode"] = "auto-edit"): HostToolContext {
  const executor: HostExecutor = { kind: "host", root, shellLabel: "/bin/bash", run: () => Promise.reject(new Error("no commands")) };
  return { root, signal: new AbortController().signal, mode, outBudgetChars, redactor: REAL, executor };
}

async function run<A>(tool: Tool<A>, raw: unknown): Promise<{ readonly content: string; readonly ok: boolean }> {
  const parsed = tool.parse(raw);
  if (!parsed.ok) return { content: parsed.error, ok: false };
  const prepared = await tool.prepare(parsed.args, context, ORIGIN);
  if (prepared.refusal !== undefined) return { content: prepared.refusal, ok: false };
  const result = await tool.execute(prepared.args, context);
  return { content: result.content, ok: result.ok };
}

const expectNoPem = (content: string): void => {
  for (const body of PEM_BODY) expect(content).not.toContain(body);
};

beforeEach(async () => {
  project = await createTempProject({ "config/jwt.ts": JWT_FILE, "config.ts": `const a = 1;\nconst key = "${SK}";\nconst b = 2;\n` });
  deny = await createDenyContext(project.root);
  ledger = createFileLedger();
  context = hostContext(project.root);
});

afterEach(async () => {
  await project.cleanup();
});

describe("redactedLines", () => {
  it("keeps one line per original line, with [redacted] on each line a multi-line secret covered", () => {
    expect(redactedLines(JWT_FILE, REAL)).toEqual(["// signing key", `export const key = \``, REDACTED, REDACTED, REDACTED, REDACTED, REDACTED, "`;", "export const marker = 1;"]);
    expect(redactedLines(`const k = "${PEM}";\nnext\n`, REAL)).toEqual([`const k = "${REDACTED}`, REDACTED, REDACTED, REDACTED, `${REDACTED}";`, "next"]);
    expect(redactedLines("a\r\nb\r\n", REAL)).toEqual(["a", "b"]);
  });

  it("keeps each line's own text and number past 2,000 collapsed lines (80 keys of 27 lines)", () => {
    const body = Array.from({ length: 25 }, (_, i) => `${PEM_BODY[i % PEM_BODY.length] ?? ""}`);
    const key = ["-----BEGIN RSA PRIVATE KEY-----", ...body, "-----END RSA PRIVATE KEY-----"].join("\n");
    const text = Array.from({ length: 80 }, (_, i) => `// key ${i}\n${key}\n`).join("");
    const lines = redactedLines(text, REAL);
    expect(lines).toHaveLength(80 * 28);
    expect(lines[40 * 28]).toBe("// key 40");
    expect(lines[79 * 28]).toBe("// key 79");
    expect(lines.filter((line) => line.startsWith("// key"))).toHaveLength(80);
    expect(lines.filter((line) => line === REDACTED)).toHaveLength(80 * 27);
  });

  it("fails closed when the redactor's output cannot be placed in the text", () => {
    const odd: Redactor = { redact: (text) => `${REDACTED}${text.length}`, redactCommandOutput: (text) => text, longestSecret: 0 };
    expect(redactedLines("a\nb\n", odd)).toEqual([REDACTED, REDACTED]);
  });

  it("covers a key with no END line up to the end of the file", () => {
    const lines = redactedLines(`top\n-----BEGIN RSA PRIVATE KEY-----\n${PEM_BODY.join("\n")}\n`, REAL);
    expect(lines).toHaveLength(5);
    expect(lines[0]).toBe("top");
    expectNoPem(lines.join("\n"));
  });
});

describe("read_file", () => {
  it("redacts a PEM block and keeps the file's own line numbers", async () => {
    const out = await run(createReadFileTool({ deny, ledger }), { path: "config/jwt.ts" });
    expectNoPem(out.content);
    expect(out.content.split("\n")[8]).toBe("9: export const marker = 1;");
    expect(out.content.split("\n")[3]).toBe(`4: ${REDACTED}`);
  });
});

describe("grep", () => {
  it("never returns the body lines of a multi-line PEM key in a file that is not denied", async () => {
    const out = await run(createGrepTool({ deny, ledger }), { pattern: "^[A-Za-z0-9+/=]{40,}$" });
    expectNoPem(out.content);
    expect(out.content).toBe("No matches.");
  });

  it("gives the same answer to a right and a wrong guess at a hidden key (no match oracle)", async () => {
    const right = await run(createGrepTool({ deny, ledger }), { pattern: "sk-[a-m]" });
    const wrong = await run(createGrepTool({ deny, ledger }), { pattern: "sk-[n-z]" });
    expect(right).toEqual({ content: "No matches.", ok: true });
    expect(wrong).toEqual(right);
  });

  it("still shows matches on lines that hold no secret in a file that does", async () => {
    const out = await run(createGrepTool({ deny, ledger }), { pattern: "const", path: "config.ts" });
    expect(out.content).toBe("config.ts:1: const a = 1;\nconfig.ts:3: const b = 2;");
  });

  it("numbers matches as read_file does", async () => {
    const out = await run(createGrepTool({ deny, ledger }), { pattern: "marker" });
    expect(out.content).toBe("config/jwt.ts:9: export const marker = 1;");
  });

  it("never shows a line holding a key, so a key past column 200 leaks no prefix", async () => {
    await project.write("min.js", `${"x".repeat(190)} "${SK}" end\n`);
    const out = await run(createGrepTool({ deny, ledger }), { pattern: "end$", include: "*.js" });
    expect(out.content).toBe("No matches.");
  });
});

describe("edit_file", () => {
  it("never shows a secret in 'Closest lines' when old_string holds the [redacted] marker read_file showed", async () => {
    await run(createReadFileTool({ deny, ledger }), { path: "config.ts" });
    const out = await run(createEditFileTool({ deny, ledger }), { path: "config.ts", old_string: `const key = "${REDACTED}";\nconst b = 3;`, new_string: "const key = process.env.KEY;" });
    expect(out.ok).toBe(false);
    expect(out.content).not.toContain(SK);
    expect(out.content).toContain(`2: const key = "${REDACTED}";`);
  });

  it("keeps PEM lines out of 'Closest lines' and numbers them as in the file", async () => {
    await run(createReadFileTool({ deny, ledger }), { path: "config/jwt.ts" });
    const out = await run(createEditFileTool({ deny, ledger }), { path: "config/jwt.ts", old_string: "`;\nexport const marker = 2;", new_string: "zzz" });
    expectNoPem(out.content);
    expect(out.content).toContain("9: export const marker = 1;");
  });

  it("cuts each closest line to 500 characters and the message to the output budget", async () => {
    context = hostContext(project.root, 2_000);
    const minified = Array.from({ length: 12 }, (_, i) => `var v${i}=${"1+".repeat(10_000)}1;`).join("\n");
    await project.write("min.js", `${minified}\n`);
    await run(createReadFileTool({ deny, ledger }), { path: "min.js" });
    const out = await run(createEditFileTool({ deny, ledger }), { path: "min.js", old_string: `var v3=${"1+".repeat(10_000)}1;\nnope`, new_string: "zzz" });
    expect(out.ok).toBe(false);
    expect(out.content.length).toBeLessThanOrEqual(2_000);
    for (const line of out.content.split("\n")) expect(line.length).toBeLessThanOrEqual(510);
  });

  it("answers a guess at a hidden key the same way, right or wrong (no 'already applied' oracle)", async () => {
    await run(createReadFileTool({ deny, ledger }), { path: "config.ts" });
    const tool = createEditFileTool({ deny, ledger });
    const right = await run(tool, { path: "config.ts", old_string: "QQQ_NOT_THERE", new_string: SK.slice(0, 11) });
    const wrong = await run(tool, { path: "config.ts", old_string: "QQQ_NOT_THERE", new_string: `${SK.slice(0, 10)}X` });
    expect(right.content).not.toBe(ALREADY_APPLIED);
    expect(right.content).toBe(wrong.content.replace(`${SK.slice(0, 10)}X`, SK.slice(0, 11)));
  });

  it("refuses an in-root symlink name and leaves its target unchanged (§4.3)", async () => {
    await project.write("src/target.ts", "const t = 1;\n");
    await project.symlink("src/target.ts", "link.ts", "file");
    await run(createReadFileTool({ deny, ledger }), { path: "src/target.ts" });
    const out = await run(createEditFileTool({ deny, ledger }), { path: "link.ts", old_string: "const t = 1;", new_string: "const t = 2;" });
    expect(out.ok).toBe(false);
    expect(out.content).toMatch(/symlink|link/i);
    expect(await readFile(project.path("src/target.ts"), "utf8")).toBe("const t = 1;\n");
  });

  it("echoes only [redacted] for a replace_all whose region spans a PEM block", async () => {
    await project.write("pem.ts", `/* k */\nexport const key = \`\n${PEM}\n\`;\n/* k */\n`);
    await run(createReadFileTool({ deny, ledger }), { path: "pem.ts" });
    const out = await run(createEditFileTool({ deny, ledger }), { path: "pem.ts", old_string: "/* k */", new_string: "/* key */", replace_all: true });
    expect(out.ok).toBe(true);
    expect(out.content).toMatch(/^Edited pem\.ts 2 replacements, lines 1–9/);
    expectNoPem(out.content);
    expect(out.content.split("\n").slice(1)).toEqual([
      "1: /* key */",
      "2: export const key = `",
      ...[3, 4, 5, 6, 7].map((line) => `${line}: ${REDACTED}`),
      "8: `;",
      "9: /* key */",
    ]);
  });

  it("redacts the echoed region before cutting it", async () => {
    await project.write("wide.ts", "const a = 1;\n");
    await run(createReadFileTool({ deny, ledger }), { path: "wide.ts" });
    const out = await run(createEditFileTool({ deny, ledger }), { path: "wide.ts", old_string: "const a = 1;", new_string: `const a = "${"y".repeat(480)}${SK}";` });
    expect(out.ok).toBe(true);
    expect(out.content).not.toContain("sk-abc");
    expect(out.content).not.toContain("sk-");
  });
});

/** A provider key in the literal global set (§4.6), not matched by any pattern rule. */
const GSK = "gsk_Q7w9ZpLm3XvB8nK2rT5yH1dF6gJ4sA0c";
const WITH_GSK: Redactor = { redact: (text) => redactWith(text, [GSK]), redactCommandOutput: (text) => redactWith(text, [GSK]), longestSecret: GSK.length };
/** An sk- key whose tail is under 32 characters: redacted only while it keeps its left boundary. */
const SHORT_SK = "sk-abcdefghij0123456789";
const PEM_FILE = `// rotate this PRIVATE KEY yearly\nexport const key = \`\n${PEM}\n\`;\nexport const marker = 1;\n`;

describe("edit_file and write_file keep hidden secrets hidden (§4.6 secret lines)", () => {
  const readText = (rel: string): Promise<string> => readFile(project.path(rel), "utf8");
  const edit = async (path: string, oldString: string, newString: string): Promise<{ readonly content: string; readonly ok: boolean }> => {
    await run(createReadFileTool({ deny, ledger }), { path });
    return run(createEditFileTool({ deny, ledger }), { path, old_string: oldString, new_string: newString });
  };

  const expectRefusedUnchanged = async (out: { readonly content: string; readonly ok: boolean }, path: string, before: string): Promise<void> => {
    expect(out.ok).toBe(false);
    expect(out.content).toBe(SECRET_LINE_REFUSAL);
    expect(await readText(path)).toBe(before);
  };

  /** old_string is matched on the redacted view: raw secret text is an ordinary miss. */
  const expectMissUnchanged = async (out: { readonly content: string; readonly ok: boolean }, path: string, before: string): Promise<void> => {
    expect(out.ok).toBe(false);
    expect(out.content.startsWith("old_string was not found in the file.")).toBe(true);
    expect(await readText(path)).toBe(before);
  };

  it("cannot split an sk- key so the pattern no longer matches it: the key is unmatchable", async () => {
    const before = await readText("config.ts");
    await expectMissUnchanged(await edit("config.ts", '"sk-', '"s k-'), "config.ts", before);
    const shown = await run(createReadFileTool({ deny, ledger }), { path: "config.ts" });
    expect(shown.content).toContain(`2: const key = "${REDACTED}";`);
    expect(shown.content).not.toContain("abcdefgh");
  });

  it("cannot change a literal provider key from the global set", async () => {
    context = { ...hostContext(project.root), redactor: WITH_GSK };
    await project.write("provider.ts", `const groq = "${GSK}";\n`);
    await expectMissUnchanged(await edit("provider.ts", '"gsk_', '"gsk__'), "provider.ts", `const groq = "${GSK}";\n`);
  });

  it("refuses gluing text to a key that lives only by its left boundary, even outside the key's span", async () => {
    const before = `const key = "${SHORT_SK}";\n`;
    await project.write("short.ts", before);
    await expectRefusedUnchanged(await edit("short.ts", 'const key = "', 'const key = "a'), "short.ts", before);
  });

  it("cannot break a PEM header so the body would show", async () => {
    const before = await readText("config/jwt.ts");
    await expectMissUnchanged(await edit("config/jwt.ts", "-----BEGIN ", "-----BEGIN_"), "config/jwt.ts", before);
  });

  it("refuses a write_file overwrite of a file that holds a secret", async () => {
    await run(createReadFileTool({ deny, ledger }), { path: "config.ts" });
    const before = await readText("config.ts");
    const out = await run(createWriteFileTool({ deny, ledger }), { path: "config.ts", content: `const key = "s k-${SK.slice(3)}";\n` });
    expect(out).toEqual({ ok: false, content: SECRET_OVERWRITE_REFUSAL });
    expect(await readText("config.ts")).toBe(before);
  });

  it("refuses in ask mode before any prompt, and in a sandbox session", async () => {
    context = hostContext(project.root, 40_000, "ask");
    await project.write("short.ts", `const key = "${SHORT_SK}";\n`);
    await run(createReadFileTool({ deny, ledger }), { path: "config.ts" });
    await run(createReadFileTool({ deny, ledger }), { path: "short.ts" });
    const tool = createEditFileTool({ deny, ledger });
    const split = await tool.prepare({ path: "config.ts", old_string: '"sk-', new_string: '"s k-' }, context, ORIGIN);
    expect(split.refusal?.startsWith("old_string was not found in the file.")).toBe(true);
    expect(split.permission).toBeUndefined();
    const glued = await tool.prepare({ path: "short.ts", old_string: 'const key = "', new_string: 'const key = "a' }, context, ORIGIN);
    expect(glued.refusal).toBe(SECRET_LINE_REFUSAL);
    expect(glued.permission).toBeUndefined();
    const sandbox = fakeSandboxExecutor({ root: project.root, projectRoot: project.root });
    context = { root: project.root, signal: new AbortController().signal, mode: "auto-edit", outBudgetChars: 40_000, redactor: REAL, executor: sandbox.executor };
    const before = await readText("config.ts");
    await expectMissUnchanged(await edit("config.ts", '"sk-', '"s k-'), "config.ts", before);
    await expectRefusedUnchanged(await edit("short.ts", 'const key = "', 'const key = "a'), "short.ts", `const key = "${SHORT_SK}";\n`);
  });

  it("deletes a secret by its whole redacted line with edit_file, never by its raw text or by overwrite", async () => {
    const before = await readText("config.ts");
    await expectMissUnchanged(await edit("config.ts", `"${SK}"`, "process.env.KEY"), "config.ts", before);
    expect((await edit("config.ts", `const key = "${REDACTED}";`, "const key = process.env.KEY;")).ok).toBe(true);
    await run(createReadFileTool({ deny, ledger }), { path: "config/jwt.ts" });
    const content = "// The PRIVATE KEY now comes from the environment.\nexport const key = process.env.JWT_KEY;\n";
    const rewritten = await run(createWriteFileTool({ deny, ledger }), { path: "config/jwt.ts", content });
    expect(rewritten).toEqual({ ok: false, content: SECRET_OVERWRITE_REFUSAL });
    const masked = Array.from({ length: 5 }, () => REDACTED).join("\n");
    expect((await edit("config/jwt.ts", `\`\n${masked}\n\`;`, "process.env.JWT_KEY;")).ok).toBe(true);
    expect(await readText("config/jwt.ts")).toBe("// signing key\nexport const key = process.env.JWT_KEY;\nexport const marker = 1;\n");
  });

  it("allows unrelated edits and appends in files that hold secrets", async () => {
    expect((await edit("config.ts", "const b = 2;", "const b = 3;")).ok).toBe(true);
    expect((await edit("config/jwt.ts", "marker = 1", "marker = 2")).ok).toBe(true);
    const appended = await run(createWriteFileTool({ deny, ledger }), { path: "config.ts", content: "const c = 4;\n", append: true });
    expect(appended.ok).toBe(true);
    expect(await readText("config.ts")).toBe(`const a = 1;\nconst key = "${SK}";\nconst b = 3;\nconst c = 4;\n`);
  });

  it("allows edits next to text that is already visible: a PRIVATE KEY comment, a literal [redacted]", async () => {
    await project.write("keys.ts", PEM_FILE);
    expect((await edit("keys.ts", "marker = 1", "marker = 2")).ok).toBe(true);
    await project.write("logs.ts", `// shown as ${REDACTED} in logs\nconst key = "${SK}";\nconst n = 1;\n`);
    expect((await edit("logs.ts", "const n = 1;", "const n = 2;")).ok).toBe(true);
  });
});
