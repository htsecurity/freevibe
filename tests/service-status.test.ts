import { describe, expect, it } from "vitest";
import { entryChars, estimateTokens } from "../src/agent/context.js";
import { buildStatusSnapshot, contextLimit, factsFor, runsLocally, type StatusInput } from "../src/agent/service/status.js";
import type { SessionTarget } from "../src/agent/session-window.js";
import type { HistoryEntry } from "../src/agent/types.js";
import type { Runtime } from "../src/lib/runtime.js";
import type { LiveModelInfo } from "../src/providers/live-catalog.js";
import { catalog, NOW } from "./app-views-fixtures.js";
import { testConfig } from "./helpers/fixtures.js";

function model(ref: string, over: Partial<LiveModelInfo> = {}): LiveModelInfo {
  const [providerId = "openrouter", ...rest] = ref.split("/");
  const modelId = rest.join("/");
  return {
    ref, providerId, providerName: providerId, modelId, displayName: `${modelId} name`, inputPer1M: 1, outputPer1M: 2, isFree: false, contextLength: 128_000,
    supportsTools: true, isChinese: false, quality: 0.5, speed: 0.5, keyState: "key", vendor: "acme", createdMs: NOW, general: 40, coding: 40, confidence: 1,
    capabilitySource: "measured", isNew: false, expiresSoon: false, superseded: false, eligible: true, reasoning: false, ...over,
  };
}

const LIVE = [
  model("openrouter/acme/a", { contextLength: 200_000 }),
  model("groq/acme/a", { contextLength: 64_000, isFree: true, inputPer1M: 0, outputPer1M: 0 }),
  model("kilo/acme/guess", { priceGuessed: true, contextLength: undefined }),
];
const runtime: Runtime = { catalog, config: testConfig(), keys: {} };
const HISTORY: readonly HistoryEntry[] = [{ role: "user", text: "hola" }, { role: "assistant", text: "qué tal", toolCalls: [], origin: { provider: "groq", model: "acme/a" } }];

function input(over: Partial<StatusInput> = {}): StatusInput {
  return {
    sessionModel: "openrouter/acme/a", liveModels: LIVE, runtime, localWindow: 8_192, sessionWindow: () => undefined, history: HISTORY,
    turnRequests: 2, meters: [], mode: "auto", chatOnly: false, effort: "high", sessionCostUsd: 0.25, budgetUsd: 5, running: true, ...over,
  };
}

describe("factsFor (the status bar's live facts)", () => {
  it("finds a model by ref, then by provider and id, then by its bare id", () => {
    expect(factsFor(LIVE, undefined, "openrouter/acme/a")).toEqual({ name: "acme/a name", isFree: false, inputPer1M: 1, outputPer1M: 2, contextLength: 200_000 });
    expect(factsFor(LIVE, "groq", "acme/a")?.contextLength).toBe(64_000);
    expect(factsFor(LIVE, undefined, "acme/a")?.contextLength).toBe(200_000);
    expect(factsFor(LIVE, "kilo", "acme/guess")).toEqual({ name: "acme/guess name", isFree: false, inputPer1M: 1, outputPer1M: 2, priceGuessed: true });
    expect(factsFor(LIVE, "nvidia", "acme/a")).toBeUndefined();
    expect(factsFor(LIVE, undefined, "nothing")).toBeUndefined();
  });
});

describe("runsLocally", () => {
  it("follows the last answer, else the session model's own id", () => {
    expect(runsLocally({ origin: { provider: "ollama", model: "qwen3:8b" }, privacy: "local" }, "openrouter/acme/a", runtime)).toBe(true);
    expect(runsLocally({ origin: { provider: "groq", model: "acme/a" }, privacy: "no" }, "ollama/qwen3:8b", runtime)).toBe(false);
    expect(runsLocally(undefined, "ollama/qwen3:8b", runtime)).toBe(true);
    expect(runsLocally(undefined, "ollama/qwen3-coder:480b-cloud", runtime)).toBe(false);
    expect(runsLocally(undefined, "freevibe/agent", runtime)).toBe(false);
  });
});

describe("contextLimit", () => {
  it("uses the local num_ctx for a model on this machine, never the catalog's context", () => {
    const last = { origin: { provider: "ollama", model: "acme/a" }, privacy: "local" as const };
    expect(contextLimit(input({ last, sessionWindow: () => 1 }), { isFree: true, inputPer1M: 0, outputPer1M: 0, contextLength: 99 })).toBe(8_192);
  });

  it("prefers the session window, then the facts, then the session model's facts, then the local window", () => {
    const seen: SessionTarget[] = [];
    const last = { origin: { provider: "groq", model: "acme/a" }, privacy: "no" as const };
    expect(contextLimit(input({ last, sessionWindow: (target) => { seen.push(target); return 32_000; } }), undefined)).toBe(32_000);
    expect(seen).toEqual([{ model: "openrouter/acme/a", lastProvider: "groq" }]);
    expect(contextLimit(input(), { isFree: false, inputPer1M: 1, outputPer1M: 1, contextLength: 50_000 })).toBe(50_000);
    expect(contextLimit(input(), undefined)).toBe(200_000);
    expect(contextLimit(input({ sessionModel: "freevibe/agent" }), undefined)).toBe(8_192);
  });
});

describe("buildStatusSnapshot (what the footer shows, as data)", () => {
  it("names the last answer's served model, estimates the context and keeps the run's facts", () => {
    const last = { origin: { provider: "groq", model: "freevibe/agent", served: "acme/a" }, privacy: "no" as const };
    const snapshot = buildStatusSnapshot(input({ last, sessionModel: "freevibe/agent" }));
    expect(snapshot).toEqual({
      last, model: "freevibe/agent", facts: { name: "acme/a name", isFree: true, inputPer1M: 0, outputPer1M: 0, contextLength: 64_000 },
      context: { estimate: estimateTokens(HISTORY.reduce((sum, entry) => sum + entryChars(entry), 0)), limit: 64_000 },
      turnRequests: 2, meters: [], mode: "auto", chatOnly: false, effort: "high", sessionCostUsd: 0.25, budgetUsd: 5, running: true,
    });
    expect(JSON.parse(JSON.stringify(snapshot))).toEqual(snapshot);
  });

  it("before any answer names the session model", () => {
    const snapshot = buildStatusSnapshot(input({ sandbox: "offline", notice: { kind: "landing" }, stoppedBy: "done" }));
    expect([snapshot.facts?.name, snapshot.context?.limit, snapshot.sandbox, snapshot.notice, snapshot.stoppedBy]).toEqual(["acme/a name", 200_000, "offline", { kind: "landing" }, "done"]);
    expect("last" in snapshot).toBe(false);
  });
});
