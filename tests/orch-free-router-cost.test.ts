/**
 * v0.4 orch a5#1: a session with no keys, all on free models, showed "Cost ~$0.0040" in /stats. The free
 * Kilo router (kilo-auto/free) answers with the id of the model that served it (reflection/beam-contributor),
 * which no price list knows, so it was priced at the $1/$3 guess. A request asked of a model known to be
 * free costs $0 whoever served it; a provider's own reported charge still wins. No network.
 */
import { describe, expect, it } from "vitest";
import { knownFreeModel } from "../src/agent/orchestrator/pricing.js";
import { costOfCall } from "../src/agent/session-setup.js";
import { billAnswer, createSpendMeter } from "../src/agent/spend.js";
import { SessionStatsTracker } from "../src/agent/stats.js";
import type { AgentEvent } from "../src/agent/types.js";
import { statsPanelLines } from "../src/app/views/stats-panel.js";
import { plain, viewContext } from "./app-views-fixtures.js";

const SERVED = "reflection/beam-contributor";
const counts = { promptTokens: 1199, completionTokens: 76, cachedTokens: 0 };

function routerRequest(cachedTokens = 0): Extract<AgentEvent, { type: "request-done" }> {
  return { type: "request-done", origin: { provider: "kilo", model: "kilo-auto/free", served: SERVED }, promptTokens: 1199, completionTokens: 76, cachedTokens, estimated: false, reasoningChars: 0, latencyMs: 1500 };
}

describe("a request asked of a free model costs nothing, whoever served it", () => {
  it("the price function: $0 for the free router, the guess only when nothing says free", () => {
    expect(costOfCall({ provider: "kilo", model: SERVED, ...counts })).toBeGreaterThan(0);
    expect(costOfCall({ provider: "kilo", model: SERVED, requested: "kilo-auto/free", ...counts })).toBe(0);
    expect(costOfCall({ provider: "kilo", model: SERVED, requested: "meta/muse-ember-1.1:free", ...counts })).toBe(0);
  });

  it("a paid or unknown requested model is still priced by what served it", () => {
    expect(costOfCall({ provider: "kilo", model: SERVED, requested: "some/unknown-model", ...counts })).toBeGreaterThan(0);
    expect(costOfCall({ provider: "anthropic", model: "claude-opus-4-5", requested: "claude-opus-4-5", ...counts })).toBeGreaterThan(0);
  });

  it("a paid served model is priced by itself, whatever free-looking id was asked for (review sec-agent 1)", () => {
    const big = { promptTokens: 1_000_000, completionTokens: 1_000_000, cachedTokens: 0 };
    const cases: ReadonlyArray<readonly [provider: string, served: string, requested: string]> = [
      ["mycustom", "gpt-5.2", "router:free"],
      ["mycustom", "gpt-5.2", "x/kilo-auto/free"],
      ["openrouter", "anthropic/claude-opus-4.5", "anthropic/claude-opus-4.5:free"],
      ["requesty", "openai/gpt-5.2", "nvidia/nemotron-3-ultra-550b-a55b"],
      ["kilo", "anthropic/claude-opus-4.5", "kilo-auto/free"],
    ];
    for (const [provider, model, requested] of cases) {
      const servedAlone = costOfCall({ provider, model, ...big });
      expect(servedAlone, `${provider}/${model}`).toBeGreaterThan(1);
      expect(costOfCall({ provider, model, requested, ...big }), `${provider}/${model} asked as ${requested}`).toBe(servedAlone);
    }
  });

  it("kilo-auto/free means free only on kilo: elsewhere an unknown served model keeps the estimate", () => {
    expect(knownFreeModel("kilo/kilo-auto/free")).toBe(true);
    expect(knownFreeModel("mycustom/x/kilo-auto/free")).toBe(false);
    const elsewhere = costOfCall({ provider: "mycustom", model: SERVED, requested: "x/kilo-auto/free", ...counts });
    expect(elsewhere).toBeGreaterThan(0);
    expect(elsewhere).toBe(costOfCall({ provider: "mycustom", model: SERVED, ...counts }));
  });

  it("/stats agrees with the meter: a paid served model asked for under a free-looking id is a paid row", () => {
    const stats = new SessionStatsTracker(0);
    stats.recordRequestDone({ ...routerRequest(), origin: { provider: "mycustom", model: "router:free", served: "gpt-5.2" } }, "coder");
    const snap = stats.snapshot({ now: 1_000, effort: "medium" });
    expect(snap.byModel).toMatchObject([{ requested: "router:free", isFree: false }]);
    expect(snap.byModel[0]?.costUsd).toBeGreaterThan(0);
    expect(snap.totalCostUsd).toBeGreaterThan(0);
  });

  it("what OpenRouter says it charged still wins over a free-looking id", () => {
    expect(costOfCall({ provider: "openrouter", model: "x/y", requested: "x/y:free", ...counts, costUsd: 0.02 })).toBe(0.02);
  });

  it("the meter adds nothing for it", () => {
    const meter = createSpendMeter();
    billAnswer({ meter, costOf: costOfCall }, `kilo/${SERVED}`, counts, "kilo-auto/free");
    expect(meter.spent()).toBe(0);
  });

  it("/stats: the subtask row is free, nothing is 'saved', and the total says free in both languages", () => {
    const stats = new SessionStatsTracker(0, undefined, costOfCall);
    stats.recordRequestDone(routerRequest(600), "subtask");
    stats.recordRequestDone(routerRequest(600), "subtask");
    const snap = stats.snapshot({ now: 1_000, effort: "medium" });
    expect(snap.totalCostUsd).toBe(0);
    expect(snap.cacheSavingsUsd).toBe(0);
    expect(snap.byModel).toMatchObject([{ role: "subtask", requests: 2, isFree: true, costUsd: 0 }]);
    expect(plain(statsPanelLines(snap, viewContext(120, "en"))).join("\n")).toContain("$0.00 (free/local)");
    const es = plain(statsPanelLines(snap, viewContext(120, "es"))).join("\n");
    expect(es).toContain("$0.00 (gratis/local)");
    expect(es).not.toMatch(/~<?\$0\.0[0-9]*[1-9]/u);
  });

  it("the same served model asked for directly keeps its own priced row", () => {
    const stats = new SessionStatsTracker(0, undefined, costOfCall);
    stats.recordRequestDone(routerRequest(), "subtask");
    stats.recordRequestDone({ ...routerRequest(), origin: { provider: "kilo", model: SERVED } }, "subtask");
    const rows = stats.snapshot({ now: 1_000, effort: "medium" }).byModel;
    expect(rows.map((row) => row.isFree).sort()).toEqual([false, true]);
    expect(rows.find((row) => row.isFree)).toMatchObject({ requested: "kilo-auto/free", costUsd: 0 });
    expect(rows.find((row) => !row.isFree)?.costUsd).toBeGreaterThan(0);
  });
});
