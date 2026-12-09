/**
 * buildPlan's spending hooks (web spec §3.4 T-PEND-5, §8.6), the path both clients build /plan-uso through
 * (the TUI's AppController and the web project pass `spending`): a free session with no cap never sends the
 * planner prompt to a paid model and keeps the data plan; with a cap the paid planner runs, its request is
 * billed on the meter and reported once; at the cap nothing is sent.
 */
import { describe, expect, it } from "vitest";
import { bundledCatalogDir, loadCatalogFrom } from "../src/catalog/load.js";
import { userConfigSchema } from "../src/lib/config.js";
import { mergeCustomProviders } from "../src/lib/runtime.js";
import type { TargetContext } from "../src/gateway/targets.js";
import { buildPlan, type PlanSpending } from "../src/agent/service/plan-build.js";
import { createSpendMeter, type Billing, type SpendMeter } from "../src/agent/spend.js";
import type { ChatEvent, ChatRequest, Transport } from "../src/agent/types.js";
import type { ConsultRequestDone } from "../src/agent/tools/advisor.js";

const bundled = await loadCatalogFrom(bundledCatalogDir());
const config = userConfigSchema.parse({ token: "fv-local-12345678901234567890" });
const ctx: TargetContext = { catalog: mergeCustomProviders(bundled, config), config, keys: {} };

const FREE = "kilo/acme/free-a:free";
const PAID = "openrouter/acme/paid-a";
const PLAN_JSON = JSON.stringify({ title: "Plan LLM", summary: "s", assignments: {}, roleNotes: {}, recommendations: [] });

function recordingTransport(): { readonly transport: Transport; readonly sent: ChatRequest[] } {
  const sent: ChatRequest[] = [];
  return {
    sent,
    transport: {
      async *send(request: ChatRequest): AsyncIterable<ChatEvent> {
        sent.push(request);
        yield { type: "finish", text: PLAN_JSON, reason: "stop", usage: { prompt: 1_000, completion: 500 } } as ChatEvent;
      },
    },
  };
}

function billingOf(meter: SpendMeter): Billing {
  return {
    meter,
    freeModel: (model) => model === FREE,
    paidModel: (model) => model === PAID,
    costOf: ({ model }) => (model === "acme/paid-a" ? 0.01 : 0),
  };
}

function build(meter: SpendMeter, head: string): Promise<{ readonly sent: ChatRequest[]; readonly done: ConsultRequestDone[]; readonly source: string }> {
  const { transport, sent } = recordingTransport();
  const done: ConsultRequestDone[] = [];
  const spending: PlanSpending = { billing: () => billingOf(meter), head: () => head, onRequestDone: (event) => { done.push(event); } };
  return buildPlan({
    runtime: () => ctx, localInfo: () => undefined, transport, planner: () => PAID, liveModels: () => [], marketCacheDir: "/nonexistent",
    lang: () => "es", preference: () => "balanced", budgetUsd: () => undefined, spending,
  }, { kind: "custom", text: "lo mejor" }, new AbortController().signal).then((plan) => ({ sent, done, source: plan.source }));
}

describe("buildPlan spending (T-PEND-5)", () => {
  it("a free session with no cap never sends the planner prompt to a paid model: data plan", async () => {
    const meter = createSpendMeter();
    const { sent, done, source } = await build(meter, FREE);
    expect(sent).toEqual([]);
    expect(done).toEqual([]);
    expect(source).not.toBe("llm");
  });

  it("with a cap the paid planner runs and its request is billed once on the meter", async () => {
    const meter = createSpendMeter(5);
    const { sent, done } = await build(meter, FREE);
    expect(sent.map((request) => request.model)).toEqual([PAID]);
    expect(done).toHaveLength(1);
    expect(meter.spent()).toBeGreaterThan(0);
  });

  it("at the cap nothing is sent", async () => {
    const meter = createSpendMeter(0.001);
    meter.add(0.01);
    const { sent } = await build(meter, FREE);
    expect(sent).toEqual([]);
  });
});
