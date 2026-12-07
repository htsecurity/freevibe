import { describe, expect, it } from "vitest";
import { alternateCoder, fallbackChain, isPinnedModel } from "../src/agent/orchestrator/fallback-chain.js";
import type { LiveModelInfo } from "../src/providers/live-catalog.js";

function live(ref: string, vendor: string, coding: number, extra: Partial<LiveModelInfo> = {}): LiveModelInfo {
  const modelId = ref.split("/").slice(1).join("/");
  return {
    ref, providerId: "openrouter", providerName: "OpenRouter", modelId, displayName: modelId,
    inputPer1M: 0, outputPer1M: 0, isFree: true, contextLength: 200_000, supportsTools: true, isChinese: false,
    quality: coding, speed: 50, keyState: "key", vendor, general: coding, coding, confidence: 1, capabilitySource: "measured",
    isNew: false, expiresSoon: false, superseded: false, eligible: true, reasoning: true, ...extra,
  };
}

const PRIMARY = "openrouter/nvidia/nemotron-ultra:free";
const MODELS: readonly LiveModelInfo[] = [
  live(PRIMARY, "nvidia", 40),
  live("openrouter/nvidia/nemotron-super:free", "nvidia", 45),
  live("openrouter/z-ai/glm-5:free", "z-ai", 38),
  live("openrouter/qwen/qwen-coder:free", "qwen", 30),
];

describe("fallback chain", () => {
  it("picks the best coder of a different family than the chosen model", () => {
    expect(alternateCoder(MODELS, PRIMARY, { preference: "free-first" })).toBe("openrouter/z-ai/glm-5:free");
  });

  it("is [alternate, architect] after the chosen model, without repeating it", () => {
    expect(fallbackChain({ model: PRIMARY, liveModels: MODELS, architect: "openrouter/anthropic/claude-x", prefs: { preference: "free-first" } }))
      .toEqual(["openrouter/z-ai/glm-5:free", "openrouter/anthropic/claude-x"]);
    expect(fallbackChain({ model: PRIMARY, liveModels: MODELS, architect: PRIMARY, prefs: { preference: "free-first" } }))
      .toEqual(["openrouter/z-ai/glm-5:free"]);
  });

  it("never widens the local or private route with cloud models", () => {
    expect(fallbackChain({ model: "freevibe/agent-local", liveModels: MODELS, architect: "openrouter/x/y", prefs: {} })).toEqual([]);
  });

  it("a free-only user never falls back to a paid model", () => {
    const paid = live("openrouter/anthropic/claude-x", "anthropic", 60, { isFree: false, inputPer1M: 3, outputPer1M: 15 });
    expect(alternateCoder([...MODELS, paid], PRIMARY, { preference: "free-first" })).toBe("openrouter/z-ai/glm-5:free");
  });

  it("leaves out fallbacks whose context is smaller than (or unknown against) the chosen model's window", () => {
    const models = [
      live(PRIMARY, "nvidia", 40, { contextLength: 1_000_000 }),
      live("openrouter/z-ai/glm-5:free", "z-ai", 45, { contextLength: 128_000 }),
      live("openrouter/qwen/qwen-coder:free", "qwen", 30, { contextLength: 1_000_000 }),
      live("openrouter/anthropic/claude-x", "anthropic", 60, { contextLength: 200_000, isFree: false, inputPer1M: 3, outputPer1M: 15 }),
    ];
    expect(fallbackChain({ model: PRIMARY, liveModels: models, architect: "openrouter/anthropic/claude-x", prefs: { preference: "free-first" }, minContext: 1_000_000 }))
      .toEqual(["openrouter/qwen/qwen-coder:free"]);
    expect(fallbackChain({ model: PRIMARY, liveModels: models, architect: "openrouter/unknown/arch", prefs: { preference: "free-first" }, minContext: 100_000 }))
      .toEqual(["openrouter/z-ai/glm-5:free"]);
  });

  it("pins models on a local provider and the private route: no chain", () => {
    const local = new Set(["ollama"]);
    expect(isPinnedModel("ollama/qwen3:8b", local)).toBe(true);
    expect(isPinnedModel("freevibe/agent-private")).toBe(true);
    expect(isPinnedModel(PRIMARY, local)).toBe(false);
    expect(fallbackChain({ model: "ollama/qwen3:8b", liveModels: MODELS, architect: "openrouter/x/y", prefs: {}, localProviders: local })).toEqual([]);
  });
});
