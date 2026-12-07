/**
 * CLOUD-LOCAL-ADVISOR: a helper model that is a direct local Ollama ref the embedded transport refuses (a
 * `:cloud` id, or the configured local model without tool support or not probed) is never handed to the
 * advisor or a subtask: the single helper falls back to the session
 * model, and the loop's advisor list leaves it out. A tool-capable configured local model stays.
 */
import { describe, expect, it } from "vitest";
import type { OllamaModelInfo } from "../src/agent/gateway/ollama-native.js";
import { helperModelFor, helperModels } from "../src/app/helper-models.js";
import type { Runtime } from "../src/lib/runtime.js";
import { catalog } from "./app-views-fixtures.js";
import { testConfig } from "./helpers/fixtures.js";

const SESSION = "gemini/gemini-4-flash";
const TOOLS: OllamaModelInfo = { capabilities: ["completion", "tools"] };
const NO_TOOLS: OllamaModelInfo = { capabilities: ["completion"] };

const runtimeWith = (localModel: string): Runtime => ({ catalog, config: testConfig({ localModel }), keys: {} });

function helpers(localModel: string, role: string, info: OllamaModelInfo | undefined, session = SESSION) {
  return helperModels({ sessionModel: () => session, runtime: () => runtimeWith(localModel), resolveRole: () => role, localInfo: () => info });
}

describe("CLOUD-LOCAL-ADVISOR: a local ref the embedded transport refuses is not a helper", () => {
  it("a ':cloud' configured local model as the advisor role falls back to the session model", () => {
    const local = "ollama/gpt-oss:120b-cloud";
    expect(helpers("gpt-oss:120b-cloud", local, TOOLS).advisor()).toBe(SESSION);
    expect(helpers("gpt-oss:120b-cloud", local, TOOLS).subtask("explore")).toBe(SESSION);
  });

  it("a configured local model without tool support (or not probed) falls back to the session model", () => {
    expect(helpers("qwen3-coder:30b", "ollama/qwen3-coder:30b", NO_TOOLS).advisor()).toBe(SESSION);
    expect(helpers("qwen3-coder:30b", "ollama/qwen3-coder:30b", undefined).advisor()).toBe(SESSION);
  });

  it("a local model other than the configured one is left to the transport's own probe, as before", () => {
    expect(helpers("qwen3-coder:30b", "ollama/llama3:8b", TOOLS).advisor()).toBe("ollama/llama3:8b");
  });

  it("a tool-capable configured local model stays the advisor", () => {
    expect(helpers("qwen3-coder:30b", "ollama/qwen3-coder:30b", TOOLS).advisor()).toBe("ollama/qwen3-coder:30b");
  });

  it("the loop's advisor list leaves refused local refs out", () => {
    const list = helpers("gpt-oss:120b-cloud", "ollama/gpt-oss:120b-cloud", TOOLS).advisors(["ollama/gpt-oss:120b-cloud", "groq/openai/gpt-oss-120b"]);
    expect(list).toEqual(["groq/openai/gpt-oss-120b"]);
  });

  it("the /advisor command's resolver (helperModelFor) falls back too", () => {
    expect(helperModelFor(SESSION, "ollama/gpt-oss:120b-cloud", runtimeWith("gpt-oss:120b-cloud"), { localInfo: TOOLS })).toBe(SESSION);
  });
});
