import { describe, expect, it } from "vitest";
import { analyzeMarket } from "../src/models/capability.js";
import { parseMarketEntry, splitMarketId, type MarketModel } from "../src/models/market.js";
import { optimizeTeam, type PlanCandidate } from "../src/models/optimizer.js";

const NOW = Date.UTC(2026, 11, 6);
const DAY = 86_400;
const createdDaysAgo = (days: number): number => Math.round(NOW / 1000) - days * DAY;

interface RawOptions {
  readonly prompt?: string;
  readonly completion?: string;
  readonly intel?: number;
  readonly daysAgo?: number;
  readonly expires?: string;
  readonly tools?: boolean;
}

function raw(id: string, o: RawOptions = {}): unknown {
  return {
    id,
    name: id,
    created: createdDaysAgo(o.daysAgo ?? 60),
    context_length: 200_000,
    pricing: { prompt: o.prompt ?? "0", completion: o.completion ?? "0" },
    supported_parameters: o.tools === false ? [] : ["tools"],
    ...(o.expires ? { expiration_date: o.expires } : {}),
    ...(o.intel !== undefined ? { benchmarks: { artificial_analysis: { intelligence_index: o.intel } } } : {}),
  };
}

function parse(entries: readonly unknown[]): MarketModel[] {
  return entries.map((e) => parseMarketEntry(e)).filter((m): m is MarketModel => m !== undefined);
}

describe("splitMarketId", () => {
  it("recognises aliases and variants", () => {
    expect(splitMarketId("~acme/coder-latest")).toEqual({ baseId: "acme/coder-latest", vendor: "acme", isAlias: true });
    expect(splitMarketId("acme/coder-2:free")).toEqual({ baseId: "acme/coder-2", variant: "free", vendor: "acme", isAlias: false });
  });
});

describe("parseMarketEntry", () => {
  it("marks a model whose parameters are tool parameters only (it never answers in text)", () => {
    const [toolcall, coder] = parse([
      { ...(raw("scaledown/toolcall:free") as object), supported_parameters: ["tool_choice", "tools"] },
      { ...(raw("acme/coder-3") as object), supported_parameters: ["max_tokens", "tool_choice", "tools"] },
    ]);
    expect(toolcall?.toolsOnly).toBe(true);
    expect(coder?.toolsOnly).toBeUndefined();
  });
});

describe("analyzeMarket", () => {
  it("uses measured scores, lets a free variant inherit them and flags new and expiring models", () => {
    const models = parse([
      raw("acme/coder-3", { prompt: "0.000002", completion: "0.00001", intel: 52, daysAgo: 5 }),
      raw("acme/coder-3:free", { daysAgo: 5 }),
      raw("acme/old-1", { prompt: "0.000001", completion: "0.000004", intel: 30, daysAgo: 300, expires: "2026-12-20" }),
      raw("nobody/mystery-7b:free", { daysAgo: 40 }),
    ]);
    const signals = analyzeMarket(models, { now: NOW });
    expect(signals.get("acme/coder-3")?.capability).toMatchObject({ general: 52, source: "measured", confidence: 1 });
    expect(signals.get("acme/coder-3:free")?.capability.general).toBe(52);
    expect(signals.get("acme/coder-3")?.flags.isNew).toBe(true);
    expect(signals.get("acme/old-1")?.flags.expiresSoon).toBe(true);
    // An unbenchmarked free model gets a low prior, never a price-based guess.
    expect(signals.get("nobody/mystery-7b:free")?.capability.source).toBe("none");
    expect(signals.get("nobody/mystery-7b:free")?.capability.general).toBeLessThan(20);
  });

  it("marks an older model as superseded when a newer sibling is as good and no dearer", () => {
    const models = parse([
      raw("acme/pro-2", { prompt: "0.000003", completion: "0.000015", intel: 40, daysAgo: 200 }),
      raw("acme/pro-3", { prompt: "0.000003", completion: "0.000015", intel: 48, daysAgo: 10 }),
    ]);
    const signals = analyzeMarket(models, { now: NOW });
    expect(signals.get("acme/pro-2")?.flags.superseded).toBe(true);
    expect(signals.get("acme/pro-3")?.flags.superseded).toBe(false);
  });
});

function candidate(ref: string, o: Partial<PlanCandidate> & { readonly price?: number } = {}): PlanCandidate {
  const price = o.price ?? 0;
  return {
    ref,
    vendor: ref.split("/")[0] ?? "",
    profile: { inputPer1M: price, outputPer1M: price * 4, isFree: price === 0 },
    tools: true,
    general: 30,
    coding: 30,
    confidence: 1,
    reasoning: false,
    eligible: true,
    keyed: true,
    ...o,
  };
}

describe("optimizeTeam", () => {
  const pool: readonly PlanCandidate[] = [
    candidate("v/frontier", { price: 5, general: 70, coding: 72, reasoning: true }),
    candidate("v/mid", { price: 0.8, general: 50, coding: 52 }),
    candidate("v/fast-free", { general: 28, coding: 30 }),
    candidate("v/alias-best", { price: 0.1, general: 90, coding: 90, eligible: false }),
  ];

  it("never picks an ineligible model (alias, router, expiring, superseded)", () => {
    const result = optimizeTeam({ candidates: pool, hours: 4, efforts: ["medium"], mode: "best", budgetUsd: 100 });
    expect(Object.values(result?.assignments ?? {})).not.toContain("v/alias-best");
  });

  it("free-only mode never picks a paid model", () => {
    const result = optimizeTeam({ candidates: pool, hours: 4, efforts: ["medium"], mode: "free-only" });
    expect(new Set(Object.values(result?.assignments ?? {}))).toEqual(new Set(["v/fast-free"]));
    expect(result?.totalUsd).toBe(0);
  });

  it("keeps the projected cost under the budget and keeps expensive models out of the fast roles", () => {
    const result = optimizeTeam({ candidates: pool, hours: 4, efforts: ["medium"], mode: "best", budgetUsd: 5 });
    expect(result).toBeDefined();
    expect(result?.overBudget).toBe(false);
    expect(result?.totalUsd ?? Infinity).toBeLessThanOrEqual(5);
    expect(result?.assignments.advisor).not.toBe("v/frontier");
    expect(result?.assignments.worker).not.toBe("v/frontier");
  });

  it("reports overBudget instead of failing when nothing fits", () => {
    const paidOnly = [candidate("v/paid", { price: 50, general: 60, coding: 60 }), candidate("v/cheap", { price: 0.5, general: 20, coding: 20 })];
    const result = optimizeTeam({ candidates: paidOnly, hours: 8, efforts: ["medium"], mode: "balanced", budgetUsd: 0.01 });
    expect(result?.overBudget).toBe(true);
  });

  it("returns undefined when a role has no usable model", () => {
    const noTools = [candidate("v/chat", { tools: false })];
    expect(optimizeTeam({ candidates: noTools, hours: 4, efforts: ["medium"], mode: "balanced" })).toBeUndefined();
  });
});
