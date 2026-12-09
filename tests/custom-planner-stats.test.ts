import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { bundledCatalogDir, loadCatalogFrom } from "../src/catalog/load.js";
import { userConfigSchema } from "../src/lib/config.js";
import { mergeCustomProviders } from "../src/lib/runtime.js";
import { buildCustomPlan, parseBudgetHints } from "../src/agent/orchestrator/custom-planner.js";
import { estimateCallCostUsd, projectSessionBudget } from "../src/agent/orchestrator/pricing.js";
import { SessionStatsTracker } from "../src/agent/stats.js";
import { statsPanelLines } from "../src/app/views/stats-panel.js";
import { toAnthropicBody } from "../src/gateway/anthropic.js";
import { upstreamBody } from "../src/gateway/upstream.js";
import type { TargetContext } from "../src/gateway/targets.js";
import type { FetchLike } from "../src/gateway/upstream.js";
import { clearLiveCatalogCache } from "../src/providers/live-catalog.js";
import { clearMarketCache } from "../src/models/market-source.js";
import type { ChatEvent, Transport } from "../src/agent/types.js";
import { LANGS, overflowing, plain, viewContext, WIDTHS } from "./app-views-fixtures.js";

const bundled = await loadCatalogFrom(bundledCatalogDir());

/** Offline and deterministic: the public market list from a fixture, every provider list refused. */
const MARKET = readFileSync(new URL("./fixtures/market/openrouter-models-2026-12-06.json", import.meta.url), "utf8");
const DATA_DATE = Date.UTC(2026, 11, 6);
const offlineFetch: FetchLike = async (url) => {
  if (url.startsWith("https://openrouter.ai/api/v1/models")) return new Response(url.includes("category=") ? '{"data":[]}' : MARKET, { status: 200, headers: { "content-type": "application/json" } });
  return new Response("{}", { status: 401 });
};
function fresh(): void {
  clearLiveCatalogCache();
  clearMarketCache();
}

function makeCtx(keys: Record<string, string>): TargetContext {
  const config = userConfigSchema.parse({ token: "fv-local-12345678901234567890" });
  const catalog = mergeCustomProviders(bundled, config);
  return {
    catalog,
    config,
    keys: Object.fromEntries(Object.entries(keys).map(([k, v]) => [k, { value: v, source: "env" as const }])),
  };
}

function fakeTransport(responseText: string): Transport {
  return {
    send() {
      async function* gen(): AsyncGenerator<ChatEvent> {
        yield { type: "served", provider: "anthropic", model: "claude-haiku-4-5" };
        yield { type: "finish", reason: "stop", text: responseText, toolCalls: [] };
      }
      return gen();
    },
  };
}

describe("custom AI planner, budget projection, effort & session stats", () => {
  it("parses Spanish afternoon + <20$ + best quality prompt accurately", () => {
    const hints = parseBudgetHints("quiero estar programando toda la tarde con los mejores resultados y gastar menos de 20$");
    expect(hints.budgetUsd).toBe(20);
    expect(hints.hours).toBe(4);
    expect(hints.preference).toBe("best-quality");
    expect(hints.effort).toBe("high");
  });

  it("fits a connected Anthropic + Groq + Gemini setup under $20 for an afternoon, with current models", async () => {
    fresh();
    const ctx = makeCtx({
      ANTHROPIC_API_KEY: "sk-ant-demo",
      GROQ_API_KEY: "gsk_demo",
      GEMINI_API_KEY: "AIzaDemo",
    });
    const plan = await buildCustomPlan(ctx, {
      prompt: "quiero programar toda la tarde con los mejores resultados y gastar menos de 20$",
      lang: "es",
      fetchImpl: offlineFetch,
      now: DATA_DATE,
    });
    expect(plan.source).toBe("data");
    expect(plan.budgetUsd).toBe(20);
    expect(plan.projection.totalUsd).toBeLessThanOrEqual(20);
    // Every role is explained with market data, none relies on a guess.
    for (const role of ["architect", "coder", "advisor", "worker", "reviewer"] as const) {
      const detail = plan.roleDetails[role];
      expect(detail, role).toBeDefined();
      expect(detail?.source, role).not.toBe("none");
    }
    expect(plan.marketAsOf).toBeDefined();
  });

  it("lets the LLM refine within the optimizer shortlist while rejecting hallucinated models", async () => {
    fresh();
    const ctx = makeCtx({
      ANTHROPIC_API_KEY: "sk-ant-demo",
      GROQ_API_KEY: "gsk_demo",
    });
    const prompt = "programar toda la tarde con mejores resultados y gastar menos de 20$";
    const data = await buildCustomPlan(ctx, { prompt, lang: "es", fetchImpl: offlineFetch, now: DATA_DATE });
    const transport = fakeTransport(JSON.stringify({
      title: "Plan tarde pro < $20",
      summary: "El mejor modelo para editar, uno rápido de advisor y subtareas gratis.",
      assignments: { ...data.assignments, worker: "nonexistent/hallucinated-99b" },
      roleNotes: {
        coder: "Edición principal limpia.",
        advisor: "Revisión rápida y corte de bucles.",
      },
      recommendations: ["Mantén subtareas en Groq gratis para estirar tu saldo."],
    }));

    const plan = await buildCustomPlan(ctx, {
      prompt,
      lang: "es",
      transport,
      plannerModel: data.assignments.advisor ?? "anthropic/claude-haiku-4-5",
      fetchImpl: offlineFetch,
      now: DATA_DATE,
    });

    expect(plan.source).toBe("llm");
    expect(plan.title).toBe("Plan tarde pro < $20");
    expect(plan.assignments.coder).toBe(data.assignments.coder);
    expect(plan.roleNotes.coder).toBe("Edición principal limpia.");
    expect(plan.assignments.worker).not.toBe("nonexistent/hallucinated-99b");
    expect(plan.assignments.worker).toBe(data.assignments.worker);
    expect(plan.projection.totalUsd).toBeLessThanOrEqual(20);
  });

  it("estimates call cost accurately for paid vs free models", () => {
    expect(estimateCallCostUsd("groq/qwen/qwen3.8-27b", 100_000, 10_000)).toBe(0);
    expect(estimateCallCostUsd("anthropic/claude-sonnet-4-6", 1_000_000, 1_000_000)).toBeCloseTo(18, 2);
    const proj = projectSessionBudget(
      { architect: "anthropic/claude-opus-4-6", coder: "anthropic/claude-sonnet-4-6", advisor: "anthropic/claude-haiku-4-5", worker: "groq/qwen/qwen3.8-27b", reviewer: "anthropic/claude-haiku-4-5" },
      { hours: 4, effort: "high" },
    );
    expect(proj.savingsPct).toBeGreaterThan(40);
  });

  it("maps effort to Anthropic thinking budget and OpenAI reasoning_effort while stripping from other providers", () => {
    // R4-3: 4.6 models take adaptive thinking plus output_config.effort; budget_tokens stays for Haiku 4.5 and older.
    const antHigh = toAnthropicBody({ messages: [{ role: "user", content: "hi" }], freevibe_effort: "high" }, "claude-sonnet-4-6");
    expect(antHigh).toMatchObject({ thinking: { type: "adaptive" }, output_config: { effort: "high" } });
    const antMax = toAnthropicBody({ messages: [{ role: "user", content: "hi" }], freevibe_effort: "max" }, "claude-opus-4-6");
    expect(antMax).toMatchObject({ thinking: { type: "adaptive" }, output_config: { effort: "max" } });
    const haikuMax = toAnthropicBody({ messages: [{ role: "user", content: "hi" }], freevibe_effort: "max" }, "claude-haiku-4-5");
    expect(haikuMax.thinking).toEqual({ type: "enabled", budget_tokens: 12000 });

    const openaiProvider = bundled.providers.find((p) => p.id === "openai");
    const groqProvider = bundled.providers.find((p) => p.id === "groq");
    if (!openaiProvider || !groqProvider) throw new Error("missing providers");

    const oaiBody = upstreamBody({ messages: [], freevibe_effort: "high" }, { provider: openaiProvider, model: "gpt-5.2", baseUrl: openaiProvider.baseUrl, apiKey: "k" });
    expect(oaiBody.reasoning_effort).toBe("high");
    expect("freevibe_effort" in oaiBody).toBe(false);

    const groqBody = upstreamBody({ messages: [], freevibe_effort: "high" }, { provider: groqProvider, model: "openai/gpt-oss-120b", baseUrl: groqProvider.baseUrl, apiKey: "k" });
    expect("reasoning_effort" in groqBody).toBe(false);
    expect("freevibe_effort" in groqBody).toBe(false);
  });

  it("tracks rich session stats and renders statsPanelLines cleanly across widths and languages", () => {
    const tracker = new SessionStatsTracker(1_000);
    tracker.setBaselineModel("anthropic/claude-opus-4-6");
    tracker.observeEvent({
      type: "request-done",
      origin: { provider: "anthropic", model: "claude-sonnet-4-6", served: "claude-sonnet-4-6" },
      promptTokens: 12_000,
      completionTokens: 1_500,
      estimated: false,
      reasoningChars: 420,
      latencyMs: 2_400,
      cachedTokens: 9_000,
    });
    tracker.recordRequest({
      provider: "groq",
      model: "qwen/qwen3.8-27b",
      role: "subtask",
      promptTokens: 8_000,
      completionTokens: 900,
      estimated: false,
      latencyMs: 600,
      cachedTokens: 0,
    });
    tracker.observeEvent({ type: "advisor", model: "anthropic/claude-haiku-4-5", reason: "loop", advice: "switch" });
    tracker.observeEvent({ type: "subtask-end", role: "explore", model: "groq/qwen/qwen3.8-27b", ok: true, summary: "done" });
    tracker.observeEvent({ type: "notice", notice: { kind: "loop-detected", loopKind: "oscillation", summary: "A<->B" } });
    tracker.observeEvent({ type: "turn-end", summary: { requests: 2, byProvider: { anthropic: 1, groq: 1 }, filesChanged: [], commandsRun: 1, ms: 3_000, stoppedBy: "done" } });

    const snap = tracker.snapshot({ now: 61_000, effort: "high", budgetUsd: 20 });
    expect(snap.totalRequests).toBe(2);
    expect(snap.totalPromptTokens).toBe(20_000);
    expect(snap.totalCompletionTokens).toBe(2_400);
    expect(snap.totalReasoningChars).toBe(420);
    expect(snap.avgLatencyMs).toBe(1_500);
    expect(snap.totalCostUsd).toBeGreaterThan(0);
    expect(snap.estimatedSavingsUsd).toBeGreaterThan(0);
    expect(snap.loopsDetected).toBe(1);
    expect(snap.loopsResolved).toBe(1);
    expect(snap.advisorCalls).toBe(1);
    expect(snap.subtasksRun).toBe(1);

    for (const lang of LANGS) {
      for (const cols of WIDTHS) {
        const ctx = viewContext(cols, lang);
        const lines = statsPanelLines(snap, ctx);
        expect(overflowing(lines, ctx.width)).toEqual([]);
        const rendered = plain(lines).join("\n");
        expect(rendered).toContain("Sonnet 4.6");
        expect(rendered).toContain("Qwen 3.8 27B");
      }
    }
  });
});

describe("loop stats", () => {
  const loop = { type: "notice", notice: { kind: "loop-detected", loopKind: "no-progress", summary: "x" } } as const;
  const stepStart = (step: number) => ({ type: "step-start", step }) as const;
  const turnEnd = (stoppedBy: "done" | "stuck") => ({ type: "turn-end", summary: { requests: 1, byProvider: {}, filesChanged: [], commandsRun: 0, ms: 1, stoppedBy } }) as const;

  it("a loop is resolved when no new one comes within 5 steps", () => {
    const tracker = new SessionStatsTracker(0);
    tracker.observeEvent(loop);
    for (let step = 1; step <= 5; step += 1) tracker.observeEvent(stepStart(step));
    expect(tracker.snapshot({ effort: "medium" })).toMatchObject({ loopsDetected: 1, loopsResolved: 1 });
  });

  it("a loop followed by another within 5 steps, or a turn that ends stuck, is not resolved", () => {
    const tracker = new SessionStatsTracker(0);
    tracker.observeEvent(loop);
    tracker.observeEvent(stepStart(1));
    tracker.observeEvent(loop);
    tracker.observeEvent(turnEnd("stuck"));
    expect(tracker.snapshot({ effort: "medium" })).toMatchObject({ loopsDetected: 2, loopsResolved: 0 });
  });

  it("keeps the old loopsBroken name readable as an alias of loopsDetected", () => {
    const tracker = new SessionStatsTracker(0);
    tracker.observeEvent(loop);
    tracker.observeEvent(loop);
    expect(tracker.snapshot({ effort: "medium" })).toMatchObject({ loopsDetected: 2, loopsBroken: 2 });
  });
});

describe("the planner model goes through the session's privacy hook (§0.2-6)", () => {
  it("asks the hook with the plan's own advisor and sends the request to the model it returns", async () => {
    fresh();
    const ctx = makeCtx({ ANTHROPIC_API_KEY: "sk-ant-demo", GROQ_API_KEY: "gsk_demo" });
    const prompt = "programar toda la tarde con mejores resultados y gastar menos de 20$";
    const data = await buildCustomPlan(ctx, { prompt, lang: "es", fetchImpl: offlineFetch, now: DATA_DATE });
    const sent: string[] = [];
    const asked: (string | undefined)[] = [];
    const transport = { send: (request: { model: string }) => { sent.push(request.model); return (async function* () { /* no reply */ })(); } };
    await buildCustomPlan(ctx, {
      prompt, lang: "es", transport: transport as never, fetchImpl: offlineFetch, now: DATA_DATE,
      planner: (candidate) => { asked.push(candidate); return "freevibe/agent-private"; },
    });
    expect(asked).toEqual([data.assignments.advisor]);
    expect(sent).toEqual(["freevibe/agent-private"]);
  });

  it("without a hook or an explicit planner model, no model is asked (the plan's advisor is never used unchecked)", async () => {
    fresh();
    const ctx = makeCtx({ ANTHROPIC_API_KEY: "sk-ant-demo", GROQ_API_KEY: "gsk_demo" });
    const sent: string[] = [];
    const transport = { send: (request: { model: string }) => { sent.push(request.model); return (async function* () { /* no reply */ })(); } };
    const plan = await buildCustomPlan(ctx, { prompt: "programar con mejores resultados", lang: "es", transport: transport as never, fetchImpl: offlineFetch, now: DATA_DATE });
    expect(sent).toEqual([]);
    expect(plan.source).toBe("data");
  });
});
