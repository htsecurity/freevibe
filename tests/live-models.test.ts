import { describe, expect, it } from "vitest";
import { bundledCatalogDir, loadCatalogFrom } from "../src/catalog/load.js";
import { userConfigSchema } from "../src/lib/config.js";
import { mergeCustomProviders } from "../src/lib/runtime.js";
import { clearLiveCatalogCache, discoverAllReadyModels } from "../src/providers/live-catalog.js";
import { clearMarketCache } from "../src/models/market-source.js";
import { clearLiveModelPrices, modelCostProfile } from "../src/agent/orchestrator/pricing.js";
import { buildCustomPlan, cleanPlanPrompt, parseBudgetHints } from "../src/agent/orchestrator/custom-planner.js";
import { assignRolesFromLive } from "../src/agent/orchestrator/live-scoring.js";
import { filterSearchItems } from "../src/tui/search-select.js";
import { safeLabel } from "../src/lib/sanitize.js";
import type { TargetContext } from "../src/gateway/targets.js";
import type { FetchLike } from "../src/gateway/upstream.js";

const bundled = await loadCatalogFrom(bundledCatalogDir());

const OPENROUTER_PAYLOAD = {
  data: [
    { id: "deepseek/deepseek-chat-v3.1", name: "DeepSeek: DeepSeek V3.1", context_length: 163_840, supported_parameters: ["tools", "reasoning"], pricing: { prompt: "0.0000002", completion: "0.0000008" } },
    { id: "qwen/qwen3-coder-plus", name: "Qwen: Qwen3 Coder Plus", context_length: 1_000_000, supported_parameters: ["tools"], pricing: { prompt: "0.0000003", completion: "0.0000012" } },
    { id: "moonshotai/kimi-k2-0905", name: "Moonshot: Kimi K2", context_length: 262_144, supported_parameters: ["tools"], pricing: { prompt: "0.0000006", completion: "0.0000025" } },
    { id: "z-ai/glm-4.7", name: "Z.AI: GLM 4.7", context_length: 200_000, supported_parameters: ["tools"], pricing: { prompt: "0.0000004", completion: "0.0000016" } },
    { id: "minimax/minimax-m2", name: "MiniMax: MiniMax M2", context_length: 200_000, supported_parameters: ["tools"], pricing: { prompt: "0.0000003", completion: "0.0000012" } },
    { id: "google/gemini-2.5-flash", name: "Google: Gemini 2.5 Flash", context_length: 1_048_576, supported_parameters: ["tools"], pricing: { prompt: "0.0000003", completion: "0.0000025" } },
    { id: "anthropic/claude-haiku-4.5", name: "Anthropic: Claude Haiku 4.5", context_length: 200_000, supported_parameters: ["tools"], pricing: { prompt: "0.000001", completion: "0.000005" } },
    { id: "anthropic/claude-sonnet-4.6", name: "Anthropic: Claude Sonnet 4.6", context_length: 1_000_000, supported_parameters: ["tools"], pricing: { prompt: "0.000003", completion: "0.000015" } },
    { id: "openai/gpt-5.2", name: "OpenAI: GPT-5.2", context_length: 400_000, supported_parameters: ["tools"], pricing: { prompt: "0.0000025", completion: "0.00001" } },
    { id: "x-ai/grok-4", name: "xAI: Grok 4", context_length: 256_000, supported_parameters: ["tools"], pricing: { prompt: "0.000003", completion: "0.000015" } },
    { id: "deepseek/deepseek-r1-0528:free", name: "DeepSeek: R1 (free)", context_length: 163_840, supported_parameters: ["tools"], pricing: { prompt: "0", completion: "0" } },
    { id: "meta-llama/llama-3.3-70b-instruct:free", name: "Meta: Llama 3.3 70B (free)", context_length: 131_072, supported_parameters: ["tools"], pricing: { prompt: "0", completion: "0" } },
    { id: "z-ai/glm-5.3-flash:batch", name: "Z.AI: GLM 5.3 Flash (batch)", context_length: 200_000, supported_parameters: ["tools"], pricing: { prompt: "0.0000002", completion: "0.0000008" } },
    { id: "openai/gpt-4o-mini-tts", name: "OpenAI: TTS", context_length: 2_000, pricing: { prompt: "0.0000006", completion: "0.000012" } },
    { id: "openai/text-embedding-3-small", name: "OpenAI: Embedding", context_length: 8_191, pricing: { prompt: "0.00000002", completion: "0" } },
  ],
};

const fetchImpl: FetchLike = async (url) => {
  if (url.includes("openrouter.ai") || url.includes("127.0.0.1:8765")) return new Response(JSON.stringify(OPENROUTER_PAYLOAD), { status: 200, headers: { "content-type": "application/json" } });
  return new Response(JSON.stringify({ data: [] }), { status: 200, headers: { "content-type": "application/json" } });
};

function ctxWith(key = "sk-or-v1-demo"): TargetContext {
  const config = userConfigSchema.parse({ token: "fv-local-12345678901234567890" });
  return {
    catalog: mergeCustomProviders(bundled, config),
    config,
    keys: { OPENROUTER_API_KEY: { value: key, source: "env" as const } },
  };
}

describe("live model catalog (OpenRouter unlocks every free & paid model with real prices)", () => {
  it("loads paid AND free models from OpenRouter, ignores TTS/embeddings, and parses per-1M prices", async () => {
    clearLiveCatalogCache();
    clearLiveModelPrices();
    const models = await discoverAllReadyModels(ctxWith(), { fetchImpl });
    const deepseek = models.find((m) => m.modelId === "deepseek/deepseek-chat-v3.1");
    expect(deepseek).toBeDefined();
    expect(deepseek?.isFree).toBe(false);
    expect(deepseek?.outputPer1M).toBeCloseTo(0.8, 3);
    expect(deepseek?.isChinese).toBe(true);
    expect(deepseek?.supportsTools).toBe(true);

    const freeR1 = models.find((m) => m.modelId === "deepseek/deepseek-r1-0528:free");
    expect(freeR1?.isFree).toBe(true);
    expect(freeR1?.outputPer1M).toBe(0);

    expect(models.some((m) => m.modelId.includes("tts"))).toBe(false);
    expect(models.some((m) => m.modelId.includes("embedding"))).toBe(false);
    expect(models.some((m) => m.modelId.endsWith(":batch"))).toBe(false);

    // Live prices are registered for the planner too
    expect(modelCostProfile("openrouter/deepseek/deepseek-chat-v3.1").outputPer1M).toBeCloseTo(0.8, 3);
  });

  it("searches models by name, provider, price and region words", async () => {
    clearLiveCatalogCache();
    const models = await discoverAllReadyModels(ctxWith(), { fetchImpl });
    const items = models.map((m) => ({
      value: m.ref,
      label: safeLabel(m.ref, 60),
      searchText: `${m.ref} ${m.providerName} ${m.isFree ? "free gratis" : "paid pago"} ${m.isChinese ? "chinese chino" : ""}`.toLowerCase(),
    }));
    expect(filterSearchItems(items, "deepseek").length).toBeGreaterThanOrEqual(2);
    expect(filterSearchItems(items, "free").every((i) => i.searchText.includes("free"))).toBe(true);
    expect(filterSearchItems(items, "chino").every((i) => i.searchText.includes("chino") || i.searchText.includes("chinese"))).toBe(true);
    expect(filterSearchItems(items, "claude").some((i) => i.value.includes("claude"))).toBe(true);
    expect(filterSearchItems(items, "nonexistent-model-xyz")).toHaveLength(0);
  });

  it("picks cheap premium paid models (not always free) when the user has a $20 afternoon budget", async () => {
    clearLiveCatalogCache();
    const models = await discoverAllReadyModels(ctxWith(), { fetchImpl });
    const prompt = "quiero programar toda la tarde con los mejores resultados y gastar menos de 20$, modelos de ia premium baratos, no me importa que sean chinos";
    const plan = await buildCustomPlan(ctxWith(), { prompt, lang: "es", liveModels: models });

    expect(plan.budgetUsd).toBe(20);
    expect(plan.projection.totalUsd).toBeLessThanOrEqual(20);
    expect(plan.scannedModelsCount).toBeGreaterThanOrEqual(10);
    // The coder must be a real paid premium model, never a :free one.
    expect(plan.assignments.coder).toBeDefined();
    expect(plan.assignments.coder?.endsWith(":free")).toBe(false);
    expect(plan.assignments.architect?.endsWith(":free")).toBe(false);
    expect(plan.projection.roles.some((r) => !r.isFree)).toBe(true);
  });

  it("keeps everything free when the user asks for zero spend", async () => {
    clearLiveCatalogCache();
    const models = await discoverAllReadyModels(ctxWith(), { fetchImpl });
    const plan = await buildCustomPlan(ctxWith(), { prompt: "programar toda la tarde sin gastar nada, solo gratis", lang: "es", liveModels: models });
    expect(plan.budgetUsd === 0 || plan.budgetUsd === undefined).toBe(true);
    for (const role of plan.projection.roles) expect(role.isFree, role.role).toBe(true);
  });

  it("repairs a doubled pasted command and still parses the budget", () => {
    const doubled = "/plan-uso quiero programar toda la tarde con los mejores resultados y gastar menos de 20$/plan-uso quiero programar toda la tarde con los mejores resultados y gastar menos de 20$";
    expect(cleanPlanPrompt(doubled)).toBe("quiero programar toda la tarde con los mejores resultados y gastar menos de 20$");
    expect(parseBudgetHints(doubled).budgetUsd).toBe(20);
  });

  it("prices a direct paid provider from the market and keeps guessed prices out of plans", async () => {
    clearLiveCatalogCache();
    clearLiveModelPrices();
    const unpriced = { data: [{ id: "anthropic/claude-haiku-4.5", supported_parameters: ["tools"] }, { id: "acme/secret-model-9", supported_parameters: ["tools"] }] };
    const withUnpriced: FetchLike = async (url, init) => (url.includes("127.0.0.1:8766")
      ? new Response(JSON.stringify(unpriced), { status: 200, headers: { "content-type": "application/json" } })
      : fetchImpl(url, init));
    const config = userConfigSchema.parse({
      token: "fv-local-12345678901234567890",
      customProviders: [{ id: "direct", name: "Direct Paid", protocol: "openai", baseUrl: "http://127.0.0.1:8766/v1", tier: "paid", models: [{ id: "placeholder", tags: ["coder", "tools"] }] }],
    });
    const ctx: TargetContext = { catalog: mergeCustomProviders(bundled, config), config, keys: { OPENROUTER_API_KEY: { value: "sk-or-v1-demo", source: "env" as const } } };
    const models = await discoverAllReadyModels(ctx, { fetchImpl: withUnpriced });
    const known = models.find((m) => m.ref === "direct/anthropic/claude-haiku-4.5");
    const unknown = models.find((m) => m.ref === "direct/acme/secret-model-9");
    expect(known).toMatchObject({ inputPer1M: 1, outputPer1M: 5, eligible: true });
    expect(known?.priceGuessed).toBeUndefined();
    expect(unknown?.priceGuessed).toBe(true);
    expect(unknown?.eligible).toBe(false);
    // 0.5.2: an ineligible model says why (the arena's refusal names it); an eligible one has no reason.
    expect(unknown?.ineligible).toBe("price-guessed");
    expect(known?.ineligible).toBeUndefined();
  });

  it("names why a listed model is not eligible: a router", async () => {
    clearLiveCatalogCache();
    const listed = { data: [{ id: "acme/auto", supported_parameters: ["tools"], pricing: { prompt: "0", completion: "0" } }, { id: "acme/fixed:free", supported_parameters: ["tools"], pricing: { prompt: "0", completion: "0" } }] };
    const routed: FetchLike = async (url, init) => (url.includes("127.0.0.1:8767")
      ? new Response(JSON.stringify(listed), { status: 200, headers: { "content-type": "application/json" } })
      : fetchImpl(url, init));
    const config = userConfigSchema.parse({
      token: "fv-local-12345678901234567890",
      customProviders: [{ id: "routed", name: "Routed", protocol: "openai", baseUrl: "http://127.0.0.1:8767/v1", tier: "free", models: [{ id: "placeholder", tags: ["coder", "tools"] }] }],
    });
    const ctx: TargetContext = { catalog: mergeCustomProviders(bundled, config), config, keys: {} };
    const models = await discoverAllReadyModels(ctx, { fetchImpl: routed });
    expect(models.find((m) => m.ref === "routed/acme/auto")).toMatchObject({ eligible: false, ineligible: "route" });
    expect(models.find((m) => m.ref === "routed/acme/fixed:free")).toMatchObject({ eligible: true });
    expect(models.find((m) => m.ref === "routed/acme/fixed:free")?.ineligible).toBeUndefined();
  });

  it("names why a listed model is not eligible: it returns tool calls only, never text (ScaleDown Toolcall)", async () => {
    clearLiveCatalogCache();
    const listed = { data: [
      { id: "acme/caller:free", supported_parameters: ["tool_choice", "tools"], pricing: { prompt: "0", completion: "0" } },
      { id: "scaledown/toolcall:free", pricing: { prompt: "0", completion: "0" } },
      { id: "acme/fixed:free", supported_parameters: ["tools"], pricing: { prompt: "0", completion: "0" } },
      { id: "acme/full:free", supported_parameters: ["max_tokens", "temperature", "tool_choice", "tools"], pricing: { prompt: "0", completion: "0" } },
    ] };
    const toolOnly: FetchLike = async (url, init) => (url.includes("127.0.0.1:8768")
      ? new Response(JSON.stringify(listed), { status: 200, headers: { "content-type": "application/json" } })
      : fetchImpl(url, init));
    const config = userConfigSchema.parse({
      token: "fv-local-12345678901234567890",
      customProviders: [{ id: "tooly", name: "Tooly", protocol: "openai", baseUrl: "http://127.0.0.1:8768/v1", tier: "free", models: [{ id: "placeholder", tags: ["coder", "tools"] }] }],
    });
    const ctx: TargetContext = { catalog: mergeCustomProviders(bundled, config), config, keys: {} };
    const models = await discoverAllReadyModels(ctx, { fetchImpl: toolOnly });
    // Only tool parameters listed (tool_choice among them), or the ScaleDown Toolcall id itself: no text answer.
    expect(models.find((m) => m.ref === "tooly/acme/caller:free")).toMatchObject({ eligible: false, ineligible: "no-text" });
    expect(models.find((m) => m.ref === "tooly/scaledown/toolcall:free")).toMatchObject({ eligible: false, ineligible: "no-text" });
    expect(models.find((m) => m.ref === "tooly/acme/fixed:free")?.ineligible).toBeUndefined();
    expect(models.find((m) => m.ref === "tooly/acme/full:free")?.ineligible).toBeUndefined();
  });

  it("queries a keyless custom gateway too (only anonymous Kilo is restricted to free models)", async () => {
    clearLiveCatalogCache();
    const config = userConfigSchema.parse({
      token: "fv-local-12345678901234567890",
      customProviders: [{ id: "mock", name: "Mock Gateway", protocol: "openai", baseUrl: "http://127.0.0.1:8765/v1", tier: "paid", models: [{ id: "placeholder", tags: ["coder", "tools"] }] }],
    });
    const ctx: TargetContext = { catalog: mergeCustomProviders(bundled, config), config, keys: {} };
    const models = await discoverAllReadyModels(ctx, { fetchImpl });
    expect(models.some((m) => m.ref === "mock/moonshotai/kimi-k2-0905")).toBe(true);
    expect(models.some((m) => m.ref === "mock/z-ai/glm-4.7")).toBe(true);
  });

  it("keeps OpenRouter's paid models when its keyed list stalls, from the public list with the same prices", async () => {
    clearLiveCatalogCache();
    clearLiveModelPrices();
    clearMarketCache();
    // OpenRouter's keyed /models can stall for minutes while the public one answers at once (seen 2026-12-10).
    const keyedStalls: FetchLike = async (url, init) => {
      const headers = new Headers(init?.headers);
      if (url.includes("openrouter.ai") && headers.has("authorization")) throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
      return fetchImpl(url, init);
    };
    const models = await discoverAllReadyModels(ctxWith(), { fetchImpl: keyedStalls });
    const paid = models.find((m) => m.ref === "openrouter/deepseek/deepseek-chat-v3.1");
    expect(paid?.isFree).toBe(false);
    expect(paid?.keyState).toBe("key");
    expect(paid?.eligible).toBe(true);
    expect(paid?.outputPer1M).toBeCloseTo(0.8, 3);
    expect(models.some((m) => m.ref === "openrouter/anthropic/claude-sonnet-4.6")).toBe(true);
  });

  it("assigns live roles per preference, not the same static free catalog", async () => {
    clearLiveCatalogCache();
    const models = await discoverAllReadyModels(ctxWith(), { fetchImpl });
    const paid = assignRolesFromLive(models, { preference: "best-quality", budgetUsd: 20, wantsCheapPremium: true, wantsChineseOk: true });
    const free = assignRolesFromLive(models, { preference: "free-first" });
    expect(paid.coder).toBeDefined();
    expect(free.coder?.endsWith(":free")).toBe(true);
    expect(paid.coder).not.toBe(free.coder);
  });
});
