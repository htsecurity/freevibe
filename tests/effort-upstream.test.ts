/**
 * A3 item 3: /esfuerzo reaches OpenRouter as `reasoning: { effort }`, clamped to the efforts the model
 * publishes in the market list, and direct OpenAI decides from the same live data, not a name regex.
 */
import { afterEach, describe, expect, it } from "vitest";
import { bundledCatalogDir, loadCatalogFrom } from "../src/catalog/load.js";
import { clampEffort, marketReasoningEfforts } from "../src/gateway/effort.js";
import { startGateway, type RunningGateway } from "../src/gateway/server.js";
import type { Target } from "../src/gateway/targets.js";
import { upstreamBody } from "../src/gateway/upstream.js";
import { buildMarketIndex, type MarketModel } from "../src/models/market.js";
import { chatJson, keysFor, replyJson, startMockUpstream, testCatalog, testConfig, type MockUpstream } from "./helpers/fixtures.js";

const bundled = await loadCatalogFrom(bundledCatalogDir());
const provider = (id: string) => {
  const found = bundled.providers.find((p) => p.id === id);
  if (!found) throw new Error(`missing ${id}`);
  return found;
};
const target = (id: string, model: string): Target => ({ provider: provider(id), model, baseUrl: provider(id).baseUrl, apiKey: "k" });
const efforts = (map: Record<string, readonly string[]>) => (t: Target): readonly string[] | undefined => map[t.model];

describe("clampEffort", () => {
  it("keeps a supported level, steps down to the nearest supported one, and never picks none", () => {
    expect(clampEffort("max", ["max", "xhigh", "high", "medium", "low", "none"])).toBe("max");
    expect(clampEffort("max", ["high", "medium", "none"])).toBe("high");
    expect(clampEffort("high", ["xhigh", "medium", "low"])).toBe("medium");
    expect(clampEffort("low", ["high", "medium", "none"])).toBe("medium");
    expect(clampEffort("high", ["none"])).toBeUndefined();
    expect(clampEffort("high", [])).toBeUndefined();
  });
});

describe("upstreamBody effort", () => {
  it("OpenRouter gets reasoning.effort clamped to the model's supported efforts", () => {
    const lookup = efforts({ "nvidia/nemotron-3-ultra-550b-a55b:free": ["high", "medium", "none"] });
    const body = upstreamBody({ messages: [], freevibe_effort: "max" }, target("openrouter", "nvidia/nemotron-3-ultra-550b-a55b:free"), lookup);
    expect(body.reasoning).toEqual({ effort: "high" });
    expect("freevibe_effort" in body).toBe(false);
    expect("reasoning_effort" in body).toBe(false);
  });

  it("OpenRouter models that list no efforts (or are unknown) get no reasoning field", () => {
    const lookup = efforts({ "meta/llama-x": [] });
    expect("reasoning" in upstreamBody({ messages: [], freevibe_effort: "high" }, target("openrouter", "meta/llama-x"), lookup)).toBe(false);
    expect("reasoning" in upstreamBody({ messages: [], freevibe_effort: "high" }, target("openrouter", "unknown/model"), lookup)).toBe(false);
  });

  it("direct OpenAI follows the live list, not the model name", () => {
    const lookup = efforts({ "gpt-6.2-sol": ["low", "medium", "high"], "gpt-5-chat": [] });
    expect(upstreamBody({ messages: [], freevibe_effort: "max" }, target("openai", "gpt-6.2-sol"), lookup).reasoning_effort).toBe("high");
    expect("reasoning_effort" in upstreamBody({ messages: [], freevibe_effort: "high" }, target("openai", "gpt-5-chat"), lookup)).toBe(false);
  });
});

describe("marketReasoningEfforts", () => {
  const model = (id: string, reasoningEfforts: readonly string[]): MarketModel => ({
    id, baseId: id.replace(/:.*$/u, ""), vendor: id.split("/")[0] ?? "", name: id, tools: true, reasoningEfforts, textOutput: true, isAlias: false, arena: {},
    ...(id.includes(":") ? { variant: id.split(":")[1] } : {}),
  });
  const index = buildMarketIndex([model("anthropic/claude-haiku-5.5", ["max", "high", "none"]), model("openai/gpt-6.2-sol", ["low", "high"]), model("z-ai/glm-5:free", [])], 0, "live");
  const lookup = marketReasoningEfforts(() => index);

  it("finds OpenRouter ids exactly and direct OpenAI ids by market match; unknown is undefined", () => {
    expect(lookup(target("openrouter", "anthropic/claude-haiku-5.5"))).toEqual(["max", "high", "none"]);
    expect(lookup(target("openrouter", "z-ai/glm-5:free"))).toEqual([]);
    expect(lookup(target("openai", "gpt-6.2-sol"))).toEqual(["low", "high"]);
    expect(lookup(target("openrouter", "nobody/nothing"))).toBeUndefined();
    expect(marketReasoningEfforts(() => undefined)(target("openrouter", "anthropic/claude-haiku-5.5"))).toBeUndefined();
  });
});

describe("the gateway sends the clamped effort upstream", () => {
  let upstream: MockUpstream | undefined;
  let gateway: RunningGateway | undefined;
  afterEach(async () => {
    await gateway?.close();
    await upstream?.close();
  });

  it("a max effort request to an OpenRouter model that tops out at high carries reasoning.effort = high", async () => {
    upstream = await startMockUpstream((_request, res) => replyJson(res, 200, chatJson("ok")));
    const base = testCatalog({ alpha: upstream.url, beta: upstream.url });
    const alpha = base.providers.find((p) => p.id === "alpha");
    if (!alpha) throw new Error("missing alpha");
    const catalog = { ...base, providers: [...base.providers, { ...alpha, id: "openrouter", keyEnv: "OPENROUTER_API_KEY" }] };
    gateway = await startGateway({
      catalog, config: testConfig({ port: 0 }), keys: keysFor("OPENROUTER_API_KEY"), version: "test", log: () => undefined,
      reasoningEfforts: efforts({ "nvidia/nemotron-ultra": ["high", "medium", "none"] }),
    });
    const response = await fetch(`${gateway.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { authorization: "Bearer fv-local-test-token-0123456789", "content-type": "application/json" },
      body: JSON.stringify({ model: "openrouter/nvidia/nemotron-ultra", messages: [{ role: "user", content: "hi" }], freevibe_effort: "max" }),
    });
    expect(response.status).toBe(200);
    expect(upstream.requests[0]?.body).toMatchObject({ model: "nvidia/nemotron-ultra", reasoning: { effort: "high" } });
    expect(upstream.requests[0]?.body).not.toHaveProperty("freevibe_effort");
  });
});

describe("direct OpenAI gets max_completion_tokens for a request that carries max_tokens", () => {
  let upstream: MockUpstream | undefined;
  let gateway: RunningGateway | undefined;
  afterEach(async () => {
    await gateway?.close();
    await upstream?.close();
  });

  it("renames the cap only for provider openai, and never adds one", () => {
    const capped = upstreamBody({ messages: [], max_tokens: 8_000 }, target("openai", "gpt-5-mini"));
    expect(capped).toMatchObject({ max_completion_tokens: 8_000 });
    expect(capped).not.toHaveProperty("max_tokens");
    expect(upstreamBody({ messages: [] }, target("openai", "gpt-5-mini"))).not.toHaveProperty("max_completion_tokens");
    // A caller that already sent max_completion_tokens keeps it; the stray max_tokens goes.
    expect(upstreamBody({ messages: [], max_tokens: 5, max_completion_tokens: 7 }, target("openai", "o4-mini"))).toMatchObject({ max_completion_tokens: 7 });
    expect(upstreamBody({ messages: [], max_tokens: 8_000 }, target("openrouter", "openai/gpt-5-mini"))).toMatchObject({ max_tokens: 8_000 });
  });

  it("treats an explicit null like a missing field, so a client's cap is never dropped", () => {
    const openai = target("openai", "gpt-4o");
    // A client that serializes every optional field: its numeric cap becomes max_completion_tokens.
    expect(upstreamBody({ messages: [], max_tokens: 4_096, max_completion_tokens: null }, openai)).toEqual({ messages: [], max_completion_tokens: 4_096, model: "gpt-4o" });
    // A null max_tokens is no cap: it goes, and a real max_completion_tokens stays.
    expect(upstreamBody({ messages: [], max_tokens: null, max_completion_tokens: 300 }, openai)).toEqual({ messages: [], max_completion_tokens: 300, model: "gpt-4o" });
    expect(upstreamBody({ messages: [], max_tokens: null }, openai)).toEqual({ messages: [], model: "gpt-4o" });
    expect(upstreamBody({ messages: [], max_tokens: null, max_completion_tokens: null }, openai)).toEqual({ messages: [], max_completion_tokens: null, model: "gpt-4o" });
    expect(upstreamBody({ messages: [], max_tokens: 4_096, max_completion_tokens: 200 }, openai)).toEqual({ messages: [], max_completion_tokens: 200, model: "gpt-4o" });
  });

  it("reaches a mock OpenAI upstream that refuses max_tokens as max_completion_tokens", async () => {
    upstream = await startMockUpstream(({ body }, res) => {
      if (body.max_tokens !== undefined) {
        replyJson(res, 400, { error: { message: "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.", type: "invalid_request_error" } });
        return;
      }
      replyJson(res, 200, chatJson("ok"));
    });
    const base = testCatalog({ alpha: upstream.url, beta: upstream.url });
    const alpha = base.providers.find((p) => p.id === "alpha");
    if (!alpha) throw new Error("missing alpha");
    const catalog = { ...base, providers: [...base.providers, { ...alpha, id: "openai", keyEnv: "OPENAI_API_KEY" }] };
    gateway = await startGateway({ catalog, config: testConfig({ port: 0 }), keys: keysFor("OPENAI_API_KEY"), version: "test", log: () => undefined });
    const response = await fetch(`${gateway.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { authorization: "Bearer fv-local-test-token-0123456789", "content-type": "application/json" },
      body: JSON.stringify({ model: "openai/gpt-5-mini", messages: [{ role: "user", content: "hi" }], max_tokens: 8_000, stream: false }),
    });
    expect(response.status).toBe(200);
    expect(upstream.requests[0]?.body).toMatchObject({ model: "gpt-5-mini", max_completion_tokens: 8_000 });
    expect(upstream.requests[0]?.body).not.toHaveProperty("max_tokens");
  });
});
