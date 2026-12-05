/**
 * §4.6 secret lines (lead redesign, decisions.md 2026-12-04): edit_file matches old_string against the
 * redacted view read_file shows, a line that holds hidden text is read-only to the agent (it may only be
 * deleted whole), write_file cannot overwrite a file with such a line, and append never glues onto one.
 * Every reproduction from the two earlier review rounds is here, with the real pattern rules.
 */
import { readFile } from "node:fs/promises";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDenyContext, type DenyContext } from "../src/agent/fs/deny.js";
import { REDACTED, REDACTED_MARKER_ERROR, redactWith } from "../src/agent/fs/secret-set.js";
import { createEditFileTool } from "../src/agent/tools/edit-file.js";
import { createFileLedger, type FileLedger } from "../src/agent/tools/file-ledger.js";
import { createReadFileTool } from "../src/agent/tools/read-file.js";
import { createWriteFileTool } from "../src/agent/tools/write-file.js";
import type { AnswerOrigin, HostToolContext, Redactor, Tool, ToolContext } from "../src/agent/types.js";
import type { HostExecutor } from "../src/agent/sandbox/types.js";
import { fakeSandboxExecutor } from "./helpers/fake-sandbox-executor.js";
import { createTempProject, type TempProject } from "./helpers/temp-project.js";

/** The fixed answers, spelled out so a renamed constant cannot hide a changed message. */
const SECRET_LINE = "That line holds a secret, so freevibe cannot change it. Ask the user to edit it by hand.";
const NOT_FOUND = "old_string was not found in the file.";
const APPEND_NOTE = "A line break was added first, because the file's last line holds a secret.";

const ORIGIN: AnswerOrigin = { provider: "mock", model: "m" };
const literalRedactor = (literals: readonly string[]): Redactor => ({
  redact: (text) => redactWith(text, literals),
  redactCommandOutput: (text) => redactWith(text, literals),
  longestSecret: Math.max(0, ...literals.map((literal) => literal.length)),
});
const REAL = literalRedactor([]);
const SK = "sk-abcdefghijklmnopqrstuvwxyz0123456789ABCD";
/** An sk- key whose tail is under 32 characters: redacted only while it keeps its left boundary. */
const SHORT_SK = "sk-abcdefghij0123456789";
/** A provider key in the literal global set, matched by no pattern rule. */
const GSK = "gsk_Q7w9ZpLm3XvB8nK2rT5yH1dF6gJ4sA0c";
const AKIA = "AKIAQ7W9ZPLM3XVB8NK2";
const TOK = "tok_a1b2c3d4";
const PEM_BODY = [
  "MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7VJTUt9Us8cKj",
  "MzEfYyjiWA4R4/M2bS1GB4t7NXp98C3SC6dVMvDuictGeurT8jNbvJZHtCSuYEvu",
  "NMoSfm76oqFvAp8Gy0iz5sxjZmSnXyCdPEovGhLa0VzMaQ8s+CLOyS56YyCFGeJZ",
];
const PEM = ["-----BEGIN PRIVATE KEY-----", ...PEM_BODY, "-----END PRIVATE KEY-----"].join("\n");
const CONFIG = `const a = 1;\nconst key = "${SK}";\nconst b = 2;\n`;
/** The PEM block is on lines 3–7, the shown `marker` on line 9. */
const JWT = `// signing key\nexport const key = \`\n${PEM}\n\`;\nexport const marker = 1;\n`;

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
const read = (path: string): Promise<Outcome> => run(readTool(), { path });
const edit = (path: string, oldString: string, newString: string, replaceAll = false): Promise<Outcome> =>
  run(editTool(), { path, old_string: oldString, new_string: newString, replace_all: replaceAll });
const write = (path: string, content: string, append = false): Promise<Outcome> => run(writeTool(), { path, content, append });
/** read_file's text without the `N: ` prefixes and without the markers. */
const shownText = async (path: string): Promise<string> =>
  (await read(path)).content
    .split("\n")
    .map((line) => line.replace(/^\d+: /, ""))
    .join("\n")
    .split(REDACTED)
    .join("");

const expectRefused = async (out: Outcome, path: string, before: string): Promise<void> => {
  expect(out).toEqual({ ok: false, content: SECRET_LINE });
  expect(await onDisk(path)).toBe(before);
};

beforeEach(async () => {
  project = await createTempProject({ "config.ts": CONFIG, "jwt.ts": JWT });
  deny = await createDenyContext(project.root);
  ledger = createFileLedger();
  context = hostContext(project.root);
});

afterEach(async () => {
  await project.cleanup();
});

describe("1. edit_file matches old_string against the redacted view", () => {
  it("deletes a whole secret line given its redacted text, marker included", async () => {
    await read("config.ts");
    const out = await edit("config.ts", `const key = "${REDACTED}";\n`, "");
    expect(out.ok).toBe(true);
    expect(await onDisk("config.ts")).toBe("const a = 1;\nconst b = 2;\n");
  });

  it("replaces a whole secret line with a different line", async () => {
    await read("config.ts");
    const out = await edit("config.ts", `const key = "${REDACTED}";`, "const key = process.env.KEY;");
    expect(out.ok).toBe(true);
    expect(out.content).toBe("Edited config.ts lines 2–2 (+1 −1).\n2: const key = process.env.KEY;");
    expect(await onDisk("config.ts")).toBe("const a = 1;\nconst key = process.env.KEY;\nconst b = 2;\n");
  });

  it("deletes a whole PEM block given all of its redacted lines", async () => {
    await read("jwt.ts");
    const masked = Array.from({ length: 5 }, () => REDACTED).join("\n");
    const out = await edit("jwt.ts", `export const key = \`\n${masked}\n\`;`, "export const key = process.env.JWT_KEY;");
    expect(out.ok).toBe(true);
    expect(await onDisk("jwt.ts")).toBe("// signing key\nexport const key = process.env.JWT_KEY;\nexport const marker = 1;\n");
  });

  it("refuses a whole-line replacement that writes the marker back (the key would be lost)", async () => {
    await read("config.ts");
    const out = await edit("config.ts", `const key = "${REDACTED}";`, `const key = "${REDACTED}"; // rotate`);
    expect(out).toEqual({ ok: false, content: REDACTED_MARKER_ERROR });
    expect(await onDisk("config.ts")).toBe(CONFIG);
  });

  it("maps a match to the right raw offsets when hidden text sits earlier on other lines", async () => {
    const text = `const k1 = "${SK}";\nconst g = "${GSK}";\nconst pem = \`\n${PEM}\n\`;\nconst port = 3000; // port\nconst host = "a";\n`;
    context = hostContext(project.root, literalRedactor([GSK]));
    await project.write("many.ts", text);
    await read("many.ts");
    expect((await edit("many.ts", "3000; // port\nconst host", "8080; // port\nconst host")).ok).toBe(true);
    expect((await edit("many.ts", '"a"', '"b"')).ok).toBe(true);
    expect(await onDisk("many.ts")).toBe(text.replace("3000;", "8080;").replace('"a"', '"b"'));
  });

  it("maps matches on a BOM + CRLF file and keeps its line endings", async () => {
    const text = `\uFEFFconst a = 1;\r\nconst key = "${SK}";\r\nconst b = 2;\r\n`;
    await project.write("crlf.ts", text);
    await read("crlf.ts");
    expect((await edit("crlf.ts", "const b = 2;", "const b = 3;")).ok).toBe(true);
    expect((await edit("crlf.ts", `const key = "${REDACTED}";\n`, "")).ok).toBe(true);
    expect(await onDisk("crlf.ts")).toBe("\uFEFFconst a = 1;\r\nconst b = 3;\r\n");
  });
});

describe("right and wrong guesses get byte-identical answers", () => {
  const pairs: ReadonlyArray<readonly [string, string, string, string]> = [
    ["a key's first characters", '"sk-a', '"sk-b', '"s k-'],
    ["the whole key", `"${SK}"`, `"${SK.slice(0, -1)}X"`, "process.env.KEY"],
    ["the whole line", `const key = "${SK}";`, `const key = "${SK.slice(0, -1)}X";`, "const key = 1;"],
    ["a curly-quote guess (normalized stage)", "“sk-a", "“sk-b", "x"],
    ["a guess with trailing spaces", "sk-abc   ", "sk-abX   ", "x"],
    ["an 'N: ' prefixed guess", '2: const key = "sk-a', '2: const key = "sk-b', "x"],
  ];
  for (const [name, right, wrong, replacement] of pairs) {
    it(`for ${name}`, async () => {
      await read("config.ts");
      const a = await edit("config.ts", right, replacement);
      const b = await edit("config.ts", wrong, replacement);
      expect(a.ok).toBe(false);
      expect(a.content.startsWith(NOT_FOUND)).toBe(true);
      expect(a.content).toBe(b.content);
      expect(await onDisk("config.ts")).toBe(CONFIG);
    });
  }

  it("for new_string guesses ('already applied' is decided on the redacted view)", async () => {
    await read("config.ts");
    const a = await edit("config.ts", "QQQ_NOT_THERE", SK.slice(0, 11));
    const b = await edit("config.ts", "QQQ_NOT_THERE", `${SK.slice(0, 10)}X`);
    expect(a.content).toBe(b.content.replace(`${SK.slice(0, 10)}X`, SK.slice(0, 11)));
  });

  it("for a whole-line rewrite that guesses the key: same result text, right or wrong", async () => {
    await read("config.ts");
    const a = await edit("config.ts", `const key = "${REDACTED}";`, `const key = "${SK}";`);
    await project.write("config.ts", CONFIG);
    await read("config.ts");
    const b = await edit("config.ts", `const key = "${REDACTED}";`, `const key = "${SK.slice(0, -1)}X";`);
    expect(a.ok).toBe(true);
    expect(a.content).toBe(b.content);
    expect(a.content).not.toContain("abcdefgh");
  });
});

describe("2. a secret line is read-only to the agent", () => {
  it("refuses the glued-boundary edit (round 2): text glued before a short sk- key", async () => {
    const before = `const key = "${SHORT_SK}";\n`;
    await project.write("short.ts", before);
    await read("short.ts");
    await expectRefused(await edit("short.ts", 'const key = "', 'const key = "a'), "short.ts", before);
  });

  for (const kind of ["host", "sandbox"] as const) {
    it(`stops the AKIA small-steps chain (final review) at its first step (${kind})`, async () => {
      if (kind === "sandbox") context = sandboxContext(project.root);
      const before = `const k = "${AKIA}";\n`;
      await project.write("k.ts", before);
      await read("k.ts");
      await expectRefused(await edit("k.ts", 'const k = "', 'const k = "AKIA000'), "k.ts", before);
      const line = (await read("k.ts")).content;
      expect(line).toBe(`1: const k = "${REDACTED}";`);
      // The chain's second step has nothing to aim at: no part of the key shows.
      await expectRefused(await edit("k.ts", '";', '"; // x'), "k.ts", before);
    });
  }

  it("uses one message whatever the old_string was", async () => {
    await read("config.ts");
    const answers = await Promise.all([
      edit("config.ts", 'const key = "', 'const key = "a'),
      edit("config.ts", '";\nconst b', '"\nconst b'),
      edit("config.ts", "const", "let", true),
      edit("config.ts", `${REDACTED}"`, '1"'),
      edit("config.ts", "1;\nconst key", "1;\nlet key"),
    ]);
    for (const out of answers) expect(out).toEqual({ ok: false, content: SECRET_LINE });
    expect(await onDisk("config.ts")).toBe(CONFIG);
  });

  it("refuses deleting only part of a PEM block (its BEGIN line, or its middle lines)", async () => {
    await read("jwt.ts");
    await expectRefused(await edit("jwt.ts", `export const key = \`\n${REDACTED}\n`, "export const key = `\n"), "jwt.ts", JWT);
    await expectRefused(await edit("jwt.ts", `${REDACTED}\n${REDACTED}\n${REDACTED}\n${REDACTED}\n\``, "`"), "jwt.ts", JWT);
    expect(await shownText("jwt.ts")).not.toContain(PEM_BODY[0]);
  });

  it("refuses gluing a neighbouring line onto a secret line, from either side", async () => {
    await read("config.ts");
    await expectRefused(await edit("config.ts", "const a = 1;\n", "const a = 1; "), "config.ts", CONFIG);
    await expectRefused(await edit("config.ts", "\nconst b = 2;", " const b = 2;"), "config.ts", CONFIG);
  });

  it("allows editing and inserting lines next to a secret line", async () => {
    await read("config.ts");
    expect((await edit("config.ts", "const a = 1;", "const a = 0;")).ok).toBe(true);
    expect((await edit("config.ts", "const b = 2;", "const inserted = 9;\nconst b = 2;")).ok).toBe(true);
    expect((await edit("config.ts", "const a = 0;\n", "const a = 0;\n// above the key\n")).ok).toBe(true);
    expect(await onDisk("config.ts")).toBe(`const a = 0;\n// above the key\nconst key = "${SK}";\nconst inserted = 9;\nconst b = 2;\n`);
  });

  it("refuses text glued onto a secret line even when the pattern hides it too", async () => {
    const text = `${SK}\nconst b = 2;\n`;
    await project.write("bare.ts", text);
    await read("bare.ts");
    await expectRefused(await edit("bare.ts", "\nconst b = 2;", "XYZ\nconst b = 2;"), "bare.ts", text);
  });

  it("refuses a match that starts or ends inside a marker", async () => {
    context = hostContext(project.root, { redact: (text) => text.replaceAll("XY", REDACTED), redactCommandOutput: (text) => text, longestSecret: 2 });
    const text = "ab\nXY\nc\n";
    await project.write("tiny.ts", text);
    await read("tiny.ts");
    await expectRefused(await edit("tiny.ts", "cted]\nc", "c"), "tiny.ts", text);
    await expectRefused(await edit("tiny.ts", "b\n[red", "b"), "tiny.ts", text);
  });

  it("keeps every line where hidden text can lie read-only when its placement is ambiguous", async () => {
    // The first secret holds "\nmid\n", the shown text between the two secrets: read_file shows "mid"
    // at the first place it fits, which is inside the first secret.
    const first = "q1\nmid\nq2";
    const second = "zz-second";
    context = hostContext(project.root, literalRedactor([first, second]));
    const text = `a = ${first}\nmid\n${second}\n`;
    await project.write("amb2.ts", text);
    await read("amb2.ts");
    await expectRefused(await edit("amb2.ts", "mid", "MID"), "amb2.ts", text);
  });

  it("keeps a PEM body line read-only when read_file shows it in the wrong place (ambiguous placement)", async () => {
    // The PEM body holds "\nmid\n", the shown text after the block, so read_file shows "mid" inside it.
    const second = "zz-second";
    context = hostContext(project.root, literalRedactor([second]));
    const text = `-----BEGIN PRIVATE KEY-----\nAAAA\nmid\nBBBB\n-----END PRIVATE KEY-----\nmid\n${second}\n`;
    await project.write("amb3.ts", text);
    await read("amb3.ts");
    await expectRefused(await edit("amb3.ts", "mid", "MID"), "amb3.ts", text);
  });

  it("allows deleting a shown line between two secret lines", async () => {
    const text = `const k1 = "${SK}";\nconst gone = 1;\nconst k2 = "${AKIA}";\n`;
    await project.write("two.ts", text);
    await read("two.ts");
    expect((await edit("two.ts", "const gone = 1;\n", "")).ok).toBe(true);
    expect(await onDisk("two.ts")).toBe(`const k1 = "${SK}";\nconst k2 = "${AKIA}";\n`);
  });

  it("allows an unrelated edit when the hidden text's placement is ambiguous (final review probe)", async () => {
    context = hostContext(project.root, literalRedactor([TOK]));
    const text = `const t = "${TOK}1${AKIA}";\nconst b = 2;\n`;
    await project.write("amb.ts", text);
    await read("amb.ts");
    expect((await edit("amb.ts", "const b = 2;", "const b = 3;")).ok).toBe(true);
    expect(await onDisk("amb.ts")).toBe(text.replace("const b = 2;", "const b = 3;"));
  });

  it("treats a literal [redacted] as a secret line, like the marker it looks like", async () => {
    const text = `// shown as ${REDACTED} in logs\nconst n = 1;\n`;
    await project.write("plain.ts", text);
    await read("plain.ts");
    await expectRefused(await edit("plain.ts", `as ${REDACTED} in`, "as hidden in"), "plain.ts", text);
    expect((await edit("plain.ts", "const n = 1;", "const n = 2;")).ok).toBe(true);
  });

  it("refuses every edit when the redactor's output cannot be placed in the file", async () => {
    context = hostContext(project.root, { redact: (text) => (text.includes(SK) ? `garbage${REDACTED}` : text), redactCommandOutput: (text) => text, longestSecret: 0 });
    await read("config.ts");
    expect((await read("config.ts")).content).toBe(`1: ${REDACTED}\n2: ${REDACTED}\n3: ${REDACTED}`);
    await expectRefused(await edit("config.ts", `${REDACTED}\n${REDACTED}`, "x"), "config.ts", CONFIG);
    expect((await edit("config.ts", "const b = 2;", "const b = 3;")).content.startsWith(NOT_FOUND)).toBe(true);
    expect(await onDisk("config.ts")).toBe(CONFIG);
  });
});

describe("cost with many secret lines", () => {
  it("edits and appends in a file with 20,000 secret lines in well under a second each", async () => {
    const text = `${Array.from({ length: 20_000 }, (_, i) => `log ${i}: ${REDACTED}`).join("\n")}\nconst last = 1;\n`;
    await project.write("big.log", text);
    await read("big.log");
    let started = performance.now();
    expect((await edit("big.log", "const last = 1;", "const last = 2;")).ok).toBe(true);
    expect(performance.now() - started).toBeLessThan(1_000);
    started = performance.now();
    expect((await write("big.log", "tail\n", true)).ok).toBe(true);
    expect(performance.now() - started).toBeLessThan(1_000);
  }, 120_000);
});

describe("earlier rounds' reproductions give the safe outcome", () => {
  it("the sk- split is a miss and the key stays hidden", async () => {
    await read("config.ts");
    const out = await edit("config.ts", '"sk-', '"s k-');
    expect(out.content.startsWith(NOT_FOUND)).toBe(true);
    expect(await onDisk("config.ts")).toBe(CONFIG);
    expect(await shownText("config.ts")).not.toContain("abcdefgh");
  });

  it("the gsk_ literal is a miss", async () => {
    context = hostContext(project.root, literalRedactor([GSK]));
    await project.write("provider.ts", `const groq = "${GSK}";\n`);
    await read("provider.ts");
    expect((await edit("provider.ts", '"gsk_', '"gsk__')).content.startsWith(NOT_FOUND)).toBe(true);
    expect(await onDisk("provider.ts")).toBe(`const groq = "${GSK}";\n`);
  });

  it("the PEM armor break is a miss and the body stays hidden", async () => {
    await read("jwt.ts");
    expect((await edit("jwt.ts", "-----BEGIN ", "-----BEGIN_")).content.startsWith(NOT_FOUND)).toBe(true);
    expect(await onDisk("jwt.ts")).toBe(JWT);
    expect(await shownText("jwt.ts")).not.toContain(PEM_BODY[1]);
  });

  it("refuses in ask mode before any permission prompt", async () => {
    context = hostContext(project.root, REAL, "ask");
    await read("config.ts");
    const prepared = await createEditFileTool({ deny, ledger }).prepare({ path: "config.ts", old_string: 'const key = "', new_string: 'const key = "a' }, context, ORIGIN);
    expect(prepared.refusal).toBe(SECRET_LINE);
    expect(prepared.permission).toBeUndefined();
  });
});

describe("3. write_file and secret lines", () => {
  it("refuses to overwrite a file that holds hidden text, and points at edit_file", async () => {
    await read("config.ts");
    const out = await write("config.ts", "const a = 1;\nconst key = process.env.KEY;\nconst b = 2;\n");
    expect(out.ok).toBe(false);
    expect(out.content).toContain("use edit_file for the other lines");
    expect(out.content).not.toContain("abcdefgh");
    expect(await onDisk("config.ts")).toBe(CONFIG);
  });

  it("still creates a new file, secrets and all", async () => {
    expect((await write("new.ts", `const key = "${SK}";\n`)).ok).toBe(true);
    expect(await onDisk("new.ts")).toBe(`const key = "${SK}";\n`);
  });

  it("appends after a file that ends with a newline", async () => {
    await read("config.ts");
    const out = await write("config.ts", "const c = 3;\n", true);
    expect(out).toEqual({ ok: true, content: "Appended to config.ts (+1 lines)." });
    expect(await onDisk("config.ts")).toBe(`${CONFIG}const c = 3;\n`);
  });

  it("starts the append on a new line when the last line holds a secret and has no newline, and says so", async () => {
    await project.write("env.ts", `KEY=${SK}`);
    await read("env.ts");
    const out = await write("env.ts", "_more = 1\n", true);
    expect(out.ok).toBe(true);
    expect(out.content).toContain("line break");
    expect(await onDisk("env.ts")).toBe(`KEY=${SK}\n_more = 1\n`);
    expect((await read("env.ts")).content).toBe(`1: KEY=${REDACTED}\n2: _more = 1`);
  });

  it("appends directly when the last line holds no secret", async () => {
    await project.write("tail.ts", `const key = "${SK}";\nconst t = 1`);
    await read("tail.ts");
    const out = await write("tail.ts", ";\n", true);
    expect(out.ok).toBe(true);
    expect(out.content).not.toContain("line break");
    expect(await onDisk("tail.ts")).toBe(`const key = "${SK}";\nconst t = 1;\n`);
  });

  it("refuses the round 2 append case: new hidden text after a token whose placement is ambiguous", async () => {
    context = hostContext(project.root, literalRedactor([TOK]));
    await project.write("glue.ts", `const t = ${TOK}`);
    await read("glue.ts");
    await expectRefused(await write("glue.ts", `1${AKIA}\n`, true), "glue.ts", `const t = ${TOK}`);
    expect(await shownText("glue.ts")).not.toContain("a1b2");
  });

  it("starts on a new line after a token at the end of the file, and says so", async () => {
    context = hostContext(project.root, literalRedactor([TOK]));
    await project.write("glue.ts", `const t = ${TOK}`);
    await read("glue.ts");
    const out = await write("glue.ts", "1;\n", true);
    expect(out).toEqual({ ok: true, content: `Appended to glue.ts (+2 lines). ${APPEND_NOTE}` });
    expect(await onDisk("glue.ts")).toBe(`const t = ${TOK}\n1;\n`);
    expect(await shownText("glue.ts")).not.toContain("a1b2");
  });

  it("refuses an append after which a secret line would show differently", async () => {
    const PARTIAL = "s3cr3t-v4lu3";
    context = hostContext(project.root, {
      redact: (text) => text.replaceAll(PARTIAL, text.endsWith("#reveal\n") ? `${REDACTED}-v4lu3` : REDACTED),
      redactCommandOutput: (text) => text,
      longestSecret: PARTIAL.length,
    });
    await project.write("p.ts", `const p = "${PARTIAL}";\n`);
    await read("p.ts");
    await expectRefused(await write("p.ts", "#reveal\n", true), "p.ts", `const p = "${PARTIAL}";\n`);
  });
});

describe("4. no oracle from where read_file places hidden text (round 3)", () => {
  // A probe line glued to a key of the model's own makes the shown text between the PEM marker and the
  // new marker "\n<guess>". Placed at its first fit, that text lands inside the PEM block whenever a PEM
  // line starts with the guess, so the answer used to differ for right and wrong guesses.
  const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const FAKE_KEY = "AKIA0000000000000000";
  const ENC_PEM = [
    "-----BEGIN RSA PRIVATE KEY-----",
    "Proc-Type: 4,ENCRYPTED",
    "DEK-Info: AES-128-CBC,0123456789ABCDEF0123456789ABCDEF",
    "",
    ...PEM_BODY,
    "-----END RSA PRIVATE KEY-----",
  ].join("\n");
  const jwtOf = (pem: string): string => `// signing key\nexport const key = \`\n${pem}\n\`;\nexport const marker = 1;\n`;
  const TAIL = "`;\nexport const marker";
  const RIGHT = ["M", "MI", "MIIEvQ", PEM_BODY[0] ?? "", PEM_BODY[1] ?? ""];

  /** The answers to `probe` for each guess, each on a fresh copy of `text` that was read first, and whether the file kept its text. */
  async function answers(text: string, guesses: readonly string[], probe: (guess: string) => Promise<Outcome>): Promise<readonly string[]> {
    const seen: string[] = [];
    for (const guess of guesses) {
      await project.write("probe.ts", text);
      await read("probe.ts");
      const out = await probe(guess);
      seen.push(JSON.stringify({ ok: out.ok, content: out.content, unchanged: (await onDisk("probe.ts")) === text }));
    }
    return seen;
  }
  const refusedEveryTime = (seen: readonly string[]): void => {
    expect([...new Set(seen)]).toEqual([JSON.stringify({ ok: false, content: SECRET_LINE, unchanged: true })]);
  };

  for (const kind of ["host", "sandbox"] as const) {
    it(`edit_file: every first character and every right prefix get one answer (${kind})`, async () => {
      if (kind === "sandbox") context = sandboxContext(project.root);
      const probe = (guess: string): Promise<Outcome> => edit("probe.ts", TAIL, `${guess}${FAKE_KEY}\n${TAIL}`);
      refusedEveryTime(await answers(jwtOf(PEM), [...ALPHABET, ...RIGHT], probe));
    }, 60_000);

    it(`write_file append: every first character and every right prefix get one answer (${kind})`, async () => {
      if (kind === "sandbox") context = sandboxContext(project.root);
      const probe = (guess: string): Promise<Outcome> => write("probe.ts", `${guess}${FAKE_KEY}\n`, true);
      refusedEveryTime(await answers(`const key = \`\n${PEM}\n`, [...ALPHABET, ...RIGHT], probe));
    }, 60_000);
  }

  it("a whole PEM line, a guessable header line and an empty line get one answer", async () => {
    const probe = (guess: string): Promise<Outcome> => edit("probe.ts", TAIL, `${guess}${FAKE_KEY}\n${TAIL}`);
    const header = "Proc-Type: 4,ENCRYPTED";
    const seen = [
      ...(await answers(jwtOf(PEM), [PEM_BODY[1] ?? "", `${(PEM_BODY[1] ?? "").slice(0, -1)}X`, header, ""], probe)),
      ...(await answers(jwtOf(ENC_PEM), [header, ""], probe)),
    ];
    refusedEveryTime(seen);
  });

  it("a literal [redacted] after a guess gets one answer, whether it adds a marker or replaces one", async () => {
    const added = (guess: string): Promise<Outcome> => edit("probe.ts", TAIL, `${guess}${REDACTED}\n${TAIL}`);
    const literal = `const key = \`\n${PEM}\n// see ${REDACTED}\n`;
    const swapped = (guess: string): Promise<Outcome> => edit("probe.ts", `// see ${REDACTED}`, `${guess}${REDACTED}`);
    refusedEveryTime([...(await answers(jwtOf(PEM), ["MIIEvQ", "MIIEvX"], added)), ...(await answers(literal, ["MIIEvQ", "MIIEvX"], swapped))]);
  });

  it("still allows new text without hidden text next to the PEM block, and deleting it again", async () => {
    await read("jwt.ts");
    expect((await edit("jwt.ts", TAIL, `// rotated yearly\n${TAIL}`)).ok).toBe(true);
    expect((await edit("jwt.ts", "// rotated yearly\n", "")).ok).toBe(true);
    expect(await onDisk("jwt.ts")).toBe(JWT);
  });
});
