/**
 * R5-5: freevibe's "medio" is really medium on adaptive Claude models. The loop now sends the session's
 * effort on every request, medium included, and the direct Anthropic adapter turns it into
 * output_config.effort (the API's default is high on most models, medium only on Opus 5.5 and Haiku 5.5).
 * The OpenAI-compatible paths (OpenRouter `reasoning`, OpenAI `reasoning_effort`) still send nothing at
 * medium, as before; a request without freevibe_effort (an IDE client) still gets no effort field.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { bundledCatalogDir, loadCatalogFrom } from "../src/catalog/load.js";
import { toAnthropicBody } from "../src/gateway/anthropic.js";
import type { Target } from "../src/gateway/targets.js";
import { upstreamBody } from "../src/gateway/upstream.js";
import { hostSession, recordingHost, scriptedTransport, textAnswer } from "./helpers/agent-fixtures.js";
import { createTempProject, type TempProject } from "./helpers/temp-project.js";

const bundled = await loadCatalogFrom(bundledCatalogDir());
const provider = (id: string) => {
  const found = bundled.providers.find((p) => p.id === id);
  if (found === undefined) throw new Error(`missing ${id}`);
  return found;
};
const target = (id: string, model: string): Target => ({ provider: provider(id), model, baseUrl: provider(id).baseUrl, apiKey: "k" });
const everyEffort = (): readonly string[] => ["low", "medium", "high"];
const hi = { role: "user", content: "hi" };

describe("R5-5: the loop sends the session's effort, medium included", () => {
  let project: TempProject;
  beforeEach(async () => { project = await createTempProject({ "a.ts": "x\n" }); });
  afterEach(async () => { await project.cleanup(); });

  it.each(["medium", "low", "high"] as const)("effort %s reaches the transport", async (effort) => {
    const transport = scriptedTransport([textAnswer("alpha", "ok")]);
    const session = await hostSession(project.root, transport, recordingHost(), { effort });
    await session.runTurn("hola", new AbortController().signal);
    session.close();
    expect(transport.requests()[0]?.effort).toBe(effort);
  });
});

describe("R5-5: medium on each upstream path", () => {
  it("direct Anthropic adaptive models get output_config.effort medium, without turning thinking on", () => {
    for (const model of ["claude-opus-5-5", "claude-sonnet-5-5", "claude-opus-4-6", "claude-fable-5-2"]) {
      const body = toAnthropicBody({ messages: [hi], freevibe_effort: "medium" }, model);
      expect(body.output_config, model).toEqual({ effort: "medium" });
      expect(body, model).not.toHaveProperty("thinking");
    }
  });

  it("direct Anthropic budget models and requests without freevibe_effort get no effort field", () => {
    expect(toAnthropicBody({ messages: [hi], freevibe_effort: "medium" }, "claude-haiku-4-5")).not.toHaveProperty("output_config");
    expect(toAnthropicBody({ messages: [hi] }, "claude-opus-5-5")).not.toHaveProperty("output_config");
  });

  it("OpenRouter and OpenAI send no reasoning field at medium (unchanged), but do at the other levels", () => {
    for (const model of ["anthropic/claude-opus-4.6", "nvidia/nemotron-3-ultra-550b-a55b:free"]) {
      expect(upstreamBody({ messages: [hi], freevibe_effort: "medium" }, target("openrouter", model), everyEffort), model).not.toHaveProperty("reasoning");
      expect(upstreamBody({ messages: [hi], freevibe_effort: "high" }, target("openrouter", model), everyEffort).reasoning, model).toEqual({ effort: "high" });
    }
    expect(upstreamBody({ messages: [hi], freevibe_effort: "medium" }, target("openai", "gpt-5.2"), everyEffort)).not.toHaveProperty("reasoning_effort");
    expect(upstreamBody({ messages: [hi], freevibe_effort: "medium" }, target("openai", "gpt-5.2"))).not.toHaveProperty("reasoning_effort");
    expect(upstreamBody({ messages: [hi], freevibe_effort: "low" }, target("openai", "gpt-5.2"), everyEffort).reasoning_effort).toBe("low");
  });
});
