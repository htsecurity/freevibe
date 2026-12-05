import { describe, expect, it } from "vitest";
import { localizedSchema } from "../src/catalog/schema.js";
import { parseModelList } from "../src/providers/model-list.js";
import { parseOllamaTags } from "../src/providers/ollama.js";
import { hasNoControl, oneLine, stripControl } from "../src/lib/sanitize.js";

const ESC = "\u001b";
const OSC52 = `${ESC}]52;c;ZXZpbA==\u0007`; // "set the clipboard" escape sequence

describe("terminal-safe text from the network", () => {
  it("strips escape sequences and other control characters", () => {
    expect(stripControl(`ok${OSC52}${ESC}[2Jdone`)).toBe("ok]52;c;ZXZpbA==[2Jdone");
    expect(hasNoControl("gpt-oss-120b")).toBe(true);
    expect(hasNoControl(`model${ESC}[31m`)).toBe(false);
  });

  it("turns an error body into one short printable line", () => {
    expect(oneLine(`rate\n limited${ESC}[2J  now`, 50)).toBe("rate limited [2J now");
    expect(oneLine("x".repeat(500), 10)).toHaveLength(10);
  });

  it("drops model ids that carry control characters", () => {
    const models = parseModelList({ data: [{ id: "good/model" }, { id: `evil${OSC52}` }] });
    expect(models?.map((model) => model.id)).toEqual(["good/model"]);
  });

  it("rejects an Ollama list with a hostile model name", () => {
    expect(parseOllamaTags({ models: [{ name: `llama${ESC}[2J` }] })).toBeUndefined();
    expect(parseOllamaTags({ models: [{ name: "llama3.1:8b" }] })).toEqual([{ name: "llama3.1:8b", sizeBytes: undefined, parameterSize: undefined }]);
  });

  it("rejects catalog text with escape sequences but keeps plain newlines", () => {
    expect(localizedSchema.safeParse({ en: `hi${OSC52}`, es: "hola" }).success).toBe(false);
    expect(localizedSchema.safeParse({ en: "line one\nline two", es: "uno\ndos" }).success).toBe(true);
  });
});
