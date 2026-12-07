import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { bundledCatalogDir, loadCatalogFrom } from "../src/catalog/load.js";
import { userConfigSchema } from "../src/lib/config.js";
import { mergeCustomProviders } from "../src/lib/runtime.js";
import { clearLiveCatalogCache, discoverAllReadyModels } from "../src/providers/live-catalog.js";
import { clearLiveModelPrices } from "../src/agent/orchestrator/pricing.js";
import { buildCustomPlan, parseBudgetHints } from "../src/agent/orchestrator/custom-planner.js";
import { AGENT_ROLES } from "../src/agent/orchestrator/roles.js";
import type { TargetContext } from "../src/gateway/targets.js";
import type { FetchLike } from "../src/gateway/upstream.js";

/**
 * Real OpenRouter data captured on 2026-12-06 (the day the user saw /plan-uso recommend
 * Gemini 2.5 Pro Preview, gpt-5.2-codex, Qwen 3 Coder 30B, GLM 4.7 Flash and Qwen 3 Coder Flash).
 */
const MARKET_RAW = readFileSync(new URL("./fixtures/market/openrouter-models-2026-12-06.json", import.meta.url), "utf8");
const PROGRAMMING_RAW = readFileSync(new URL("./fixtures/market/openrouter-programming-2026-12-06.json", import.meta.url), "utf8");
const DATA_DATE_MS = Date.UTC(2026, 11, 6);
const DAY_MS = 86_400_000;

interface RawModel {
  readonly id: string;
  readonly created: number;
  readonly pricing: { readonly prompt?: string; readonly completion?: string };
  readonly supported_parameters: readonly string[];
  readonly benchmarks?: { readonly artificial_analysis?: { readonly intelligence_index?: number | null } };
}

const RAW: readonly RawModel[] = (JSON.parse(MARKET_RAW) as { data: RawModel[] }).data;
const byId = new Map(RAW.map((m) => [m.id, m]));

const json = (body: string): Response => new Response(body, { status: 200, headers: { "content-type": "application/json" } });

const fetchImpl: FetchLike = async (url) => {
  if (url.includes("category=programming")) return json(PROGRAMMING_RAW);
  if (url.includes("openrouter.ai")) return json(MARKET_RAW);
  return json(JSON.stringify({ data: [] }));
};

const bundled = await loadCatalogFrom(bundledCatalogDir());

function ctx(): TargetContext {
  const config = userConfigSchema.parse({ token: "fv-local-12345678901234567890" });
  return {
    catalog: mergeCustomProviders(bundled, config),
    config,
    keys: { OPENROUTER_API_KEY: { value: "sk-or-v1-demo", source: "env" as const } },
  };
}

function rawOf(ref: string | undefined): RawModel | undefined {
  if (!ref?.startsWith("openrouter/")) return undefined;
  return byId.get(ref.slice("openrouter/".length));
}

const price = (m: RawModel, key: "prompt" | "completion"): number => Number(m.pricing[key] ?? "0") * 1_000_000;
const intel = (m: RawModel): number => m.benchmarks?.artificial_analysis?.intelligence_index ?? 0;

/** A pick is dominated when another tool-capable model is newer, at least as smart and no dearer. */
function dominatorOf(pick: RawModel): RawModel | undefined {
  return RAW.find((other) =>
    other.id !== pick.id
    && !other.id.endsWith(":batch")
    && other.supported_parameters.includes("tools")
    && other.created > pick.created
    && intel(other) > intel(pick)
    && price(other, "prompt") <= price(pick, "prompt")
    && price(other, "completion") <= price(pick, "completion"));
}

async function plan(prompt: string) {
  clearLiveCatalogCache();
  clearLiveModelPrices();
  const runtime = ctx();
  const liveModels = await discoverAllReadyModels(runtime, { fetchImpl, forceRefresh: true });
  return buildCustomPlan(runtime, { prompt, lang: "es", liveModels, fetchImpl, now: DATA_DATE_MS });
}

const BEST_UNDER_20 = "/plan-uso quiero programar toda la tarde con los mejores resultados y gastar menos de 20$";

describe("/plan-uso picks current models from live data (no stale name lists)", () => {
  it("never recommends a model released more than a year before the data, nor the stale picks the user saw", async () => {
    const result = await plan(BEST_UNDER_20);
    const stale = ["google/gemini-2.5-pro-preview", "openai/gpt-5.2-codex", "qwen/qwen3-coder-30b-a3b-instruct", "z-ai/glm-4.7-flash", "qwen/qwen3-coder-flash"];
    for (const role of AGENT_ROLES) {
      const ref = result.assignments[role];
      expect(ref, role).toBeDefined();
      const raw = rawOf(ref);
      expect(raw, `${role} ${ref}`).toBeDefined();
      if (!raw) continue;
      expect(stale).not.toContain(raw.id);
      expect(DATA_DATE_MS - raw.created * 1000, `${role} ${raw.id} is older than a year`).toBeLessThan(365 * DAY_MS);
    }
  });

  it("no pick is dominated by a newer, smarter model that costs no more", async () => {
    const result = await plan(BEST_UNDER_20);
    for (const role of AGENT_ROLES) {
      const raw = rawOf(result.assignments[role]);
      if (!raw) continue;
      const better = dominatorOf(raw);
      expect(better?.id, `${role} ${raw.id} is dominated`).toBeUndefined();
    }
  });

  it("spends the budget on frontier-class architect and coder models when the user asks for the best results", async () => {
    const result = await plan(BEST_UNDER_20);
    const architect = rawOf(result.assignments.architect);
    const coder = rawOf(result.assignments.coder);
    expect(architect && intel(architect)).toBeGreaterThanOrEqual(45);
    expect(coder && intel(coder)).toBeGreaterThanOrEqual(45);
    expect(result.projection.totalUsd).toBeLessThanOrEqual(20);
  });

  it("keeps a $0 plan on free models only", async () => {
    const result = await plan("/plan-uso solo gratis, 0$, toda la tarde");
    for (const role of AGENT_ROLES) {
      const raw = rawOf(result.assignments[role]);
      if (!raw) continue;
      expect(price(raw, "prompt") + price(raw, "completion"), `${role} ${raw.id}`).toBe(0);
    }
  });

  it("reads a whole day, a game and complex apps from the user's real prompts", () => {
    expect(parseBudgetHints("/plan-uso quiero gastar 20$ tope durante el dia programando un juego").hours).toBe(8);
    expect(parseBudgetHints("/plan-uso Quiero utilizar openrouter y modelos baratos para llegar a los mejores resultados posibles , que pueda estar programando un dia entero y gastar menos de 20$").hours).toBe(8);
    const complex = parseBudgetHints("/plan-uso quiero gastar 20$ tope durante el dia programando aplicaciones complejas , que me recomiendas utilizar?");
    expect(complex.preference).toBe("best-quality");
    expect(complex.budgetUsd).toBe(20);
  });

  it("reads negations, bare budgets and 'only free' the way a Spanish user writes them", () => {
    expect(parseBudgetHints("sin chinos, 15$ toda la tarde")).toMatchObject({ excludeChinese: true, wantsChineseOk: false, budgetUsd: 15 });
    expect(parseBudgetHints("nada de modelos chinos 20 dólares").excludeChinese).toBe(true);
    expect(parseBudgetHints("no me importa que sean chinos 20$")).toMatchObject({ excludeChinese: false, wantsChineseOk: true });
    expect(parseBudgetHints("gastar 20 hasta la noche")).toMatchObject({ budgetUsd: 20, hours: 6 });
    expect(parseBudgetHints("programar con 2 hilos y 10$")).toMatchObject({ budgetUsd: 10, hours: 4 });
    expect(parseBudgetHints("solo modelos gratis").wantsFreeOnly).toBe(true);
    expect(parseBudgetHints("quiero usar únicamente modelos gratis toda la tarde").wantsFreeOnly).toBe(true);
  });

  it("suggests connecting a free API only when the data says it improves the plan", async () => {
    const free = await plan("/plan-uso solo gratis toda la tarde");
    // The free Gemini tier has a far stronger model than the best free OpenRouter one.
    expect(free.missingApiTips.some((tip) => tip.includes("/apis gemini") && tip.includes("★"))).toBe(true);
    const best = await plan(BEST_UNDER_20);
    for (const tip of best.missingApiTips) expect(tip, tip).toMatch(/★\d+.*(ahorras|mejor que)/u);
    expect(best.missingApiTips.join(" ")).not.toContain("subtareas muy rápidas");
  });

  it("leaves Chinese-made models out when the user says 'sin chinos'", async () => {
    const chinese = /deepseek|qwen|moonshot|kimi|z-ai|glm|minimax|stepfun|baidu|bytedance|tencent|xiaomi/i;
    // Without the negation this value plan picks a Chinese model, so the test proves the filter.
    const baseline = await plan("/plan-uso calidad precio 3$ toda la tarde");
    expect(Object.values(baseline.assignments).some((ref) => chinese.test(ref ?? ""))).toBe(true);
    const result = await plan("/plan-uso sin chinos, calidad precio 3$ toda la tarde");
    for (const role of AGENT_ROLES) expect(result.assignments[role] ?? "", role).not.toMatch(chinese);
  });
});
