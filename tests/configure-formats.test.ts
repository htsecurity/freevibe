import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { BLOCK_END, BLOCK_START, hasBrokenBlock, outsideBlock, renderBlock, shellQuote, splitBlock, tomlString, upsertBlock } from "../src/configure/formats/block.js";
import { parseJsonObject, renderJson, upsertBy } from "../src/configure/formats/json.js";
import { parseYaml, renderYaml, yamlSet, yamlUpsert } from "../src/configure/formats/yaml.js";
import { exportLine, openAiEnv } from "../src/configure/env.js";
import { changedLines, maskToken } from "../src/configure/render.js";

describe("strict JSON", () => {
  it("treats a missing or empty file as an empty object", () => {
    expect(parseJsonObject(undefined, "x")).toMatchObject({ ok: true, value: {} });
    expect(parseJsonObject("  \n", "x")).toMatchObject({ ok: true, value: {} });
  });

  it("refuses JSONC (comments, trailing commas) with a JSONC message", () => {
    const comment = parseJsonObject('{\n  // mine\n  "a": 1\n}', "/f.json");
    const trailing = parseJsonObject('{ "a": 1, }', "/f.json");
    for (const parsed of [comment, trailing]) {
      expect(parsed.ok).toBe(false);
      if (!parsed.ok) expect(parsed.problem.en).toContain("JSONC");
    }
  });

  it("refuses arrays and broken JSON", () => {
    expect(parseJsonObject("[1]", "x").ok).toBe(false);
    const broken = parseJsonObject("{ nope", "x");
    expect(broken.ok).toBe(false);
    if (!broken.ok) expect(broken.problem.en).toContain("not valid JSON");
  });

  it("keeps the file byte-identical when nothing changes, and keeps its indent otherwise", () => {
    const text = '{"a":   1}';
    const parsed = parseJsonObject(text, "x");
    if (!parsed.ok) throw new Error("parse");
    expect(renderJson(text, parsed, { a: 1 })).toBe(text);
    const tabbed = '{\n\t"a": 1\n}\n';
    const parsedTabs = parseJsonObject(tabbed, "x");
    if (!parsedTabs.ok) throw new Error("parse");
    expect(renderJson(tabbed, parsedTabs, { a: 1, b: 2 })).toBe('{\n\t"a": 1,\n\t"b": 2\n}\n');
  });

  it("upserts by key without touching other items", () => {
    const items = [{ name: "mine", x: 1 }, { name: "freevibe", x: 0 }];
    expect(upsertBy(items, "name", "freevibe", { name: "freevibe", x: 2 })).toEqual([{ name: "mine", x: 1 }, { name: "freevibe", x: 2 }]);
    expect(upsertBy(items, "name", "new", { name: "new" })).toHaveLength(3);
    expect(items[1]).toEqual({ name: "freevibe", x: 0 });
  });
});

describe("YAML", () => {
  it("keeps comments and only changes what differs", () => {
    const text = "# keep me\nmodel: gpt # inline\nother: 1\n";
    const parsed = parseYaml(text, "x");
    if (!parsed.ok) throw new Error("parse");
    expect(yamlSet(parsed.doc, ["other"], 1)).toBe(false);
    expect(renderYaml(text, parsed.doc, false)).toBe(text);
    expect(yamlSet(parsed.doc, ["extra", "deep"], "v")).toBe(true);
    const after = renderYaml(text, parsed.doc, true);
    expect(after).toContain("# keep me");
    expect(after).toContain("# inline");
    expect(after).toContain("deep: v");
  });

  it("upserts list items by name", () => {
    const parsed = parseYaml("models:\n  - name: a\n    x: 1\n", "x");
    if (!parsed.ok) throw new Error("parse");
    expect(yamlUpsert(parsed.doc, ["models"], "name", { name: "b", x: 2 })).toBe(true);
    expect(yamlUpsert(parsed.doc, ["models"], "name", { name: "b", x: 2 })).toBe(false);
    expect(parsed.doc.toJSON()).toEqual({ models: [{ name: "a", x: 1 }, { name: "b", x: 2 }] });
  });

  it("reports broken YAML", () => {
    expect(parseYaml("a: [1,\n", "x").ok).toBe(false);
    expect(parseYaml("- just\n- a list\n", "x").ok).toBe(false);
  });
});

describe("managed blocks", () => {
  it("appends once and replaces in place", () => {
    const first = upsertBlock("user line\n", ["a"]);
    expect(first).toBe(`user line\n\n${BLOCK_START}\n# Managed by \`freevibe configure\`. Edits inside this block are replaced on the next run.\na\n${BLOCK_END}\n`);
    expect(upsertBlock(first, ["a"])).toBe(first);
    const withTail = `${first}tail\n`;
    const replaced = upsertBlock(withTail, ["b"]);
    expect(replaced).toContain("\nb\n");
    expect(replaced).not.toContain("\na\n");
    expect(replaced.endsWith("tail\n")).toBe(true);
    expect(outsideBlock(replaced)).toBe("user line\n\ntail\n");
  });

  it("reports a block whose end marker was deleted, and never appends a second one", () => {
    const broken = `user\n${BLOCK_START}\nold\nmine\n`;
    expect(hasBrokenBlock(broken)).toBe(true);
    expect(splitBlock(broken)).toMatchObject({ block: undefined, corrupted: true });
    expect(() => upsertBlock(broken, ["a"])).toThrow();
    // An orphan start marker followed by a complete block is just as unsafe.
    expect(hasBrokenBlock(`${broken}${renderBlock(["a"])}`)).toBe(true);
    expect(hasBrokenBlock(upsertBlock("user\n", ["a"]))).toBe(false);
    expect(hasBrokenBlock("no block here\n")).toBe(false);
  });

  it("handles a file without a trailing newline", () => {
    expect(upsertBlock("x", ["a"]).startsWith("x\n\n# >>> freevibe")).toBe(true);
  });

  it("single-quotes values so bash runs nothing inside them", () => {
    const nasty = `it's $(touch /tmp/pwned) "quoted" \`tick\` $HOME`;
    const output = execFileSync("bash", ["-c", `printf '%s' ${shellQuote(nasty)}`], { encoding: "utf8" });
    expect(output).toBe(nasty);
  });

  it("escapes TOML strings", () => {
    expect(tomlString('a"b\\c')).toBe('"a\\"b\\\\c"');
  });
});

describe("env exports and previews", () => {
  it("prints exports for posix, fish and PowerShell", () => {
    const item = { name: "FREEVIBE_API_KEY", value: "fv-local-a'b" };
    expect(exportLine("posix", item)).toBe("export FREEVIBE_API_KEY='fv-local-a'\\''b'");
    expect(exportLine("fish", item)).toBe("set -gx FREEVIBE_API_KEY 'fv-local-a\\'b'");
    expect(exportLine("powershell", item)).toBe("$env:FREEVIBE_API_KEY = 'fv-local-a''b'");
    expect(openAiEnv("http://127.0.0.1:4142/v1", "tok").map((entry) => entry.name)).toEqual(["OPENAI_BASE_URL", "OPENAI_API_BASE", "OPENAI_API_KEY", "FREEVIBE_API_KEY"]);
  });

  it("masks the token and shows only changed lines", () => {
    expect(maskToken("key=fv-local-abcdefghijklmnop", "fv-local-abcdefghijklmnop")).toBe("key=fv-local-abc…");
    expect(changedLines("a\nb\nc\n", "a\nB\nc\n")).toEqual({ removed: ["b"], added: ["B"] });
    expect(changedLines("a\n", "a\nb\n")).toEqual({ removed: [], added: ["b"] });
  });
});
