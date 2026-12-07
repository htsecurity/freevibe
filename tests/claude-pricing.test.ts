/**
 * R5-2: the offline price table knows every current Claude model (input, output and cache-read USD per
 * 1M tokens, from the claude-api reference cached 2026-11-03), whatever form the id comes in (direct,
 * OpenRouter's dotted id, a dated snapshot, a gateway prefix), and prices a Claude id it does not list at
 * the highest price of its family, so /maxcost and the $5 checkpoint never under-count.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { clearLiveModelPrices, estimateCallCostUsdCached, knownModelPrice, modelCostProfile } from "../src/agent/orchestrator/pricing.js";
import { bundledCatalogDir, loadCatalogFrom } from "../src/catalog/load.js";
import type { FetchLike } from "../src/gateway/upstream.js";
import { userConfigSchema } from "../src/lib/config.js";
import type { Runtime } from "../src/lib/runtime.js";
import { clearLiveCatalogCache, discoverAllReadyModels } from "../src/providers/live-catalog.js";

beforeEach(() => {
  clearLiveModelPrices();
  clearLiveCatalogCache();
});

const PRICES: ReadonlyArray<readonly [string, number, number, number]> = [
  ["claude-opus-5-5", 4, 20, 0.2],
  ["claude-opus-5", 5, 25, 0.5],
  ["claude-opus-4-8", 5, 25, 0.5],
  ["claude-opus-4-7", 5, 25, 0.5],
  ["claude-opus-4-6", 5, 25, 0.5],
  ["claude-fable-5-2", 8, 40, 0.2],
  ["claude-mythos-5-2", 8, 40, 0.2],
  ["claude-fable-5-1", 10, 50, 0.25],
  ["claude-mythos-5-1", 10, 50, 0.25],
  ["claude-fable-5", 10, 50, 1],
  ["claude-mythos-5", 10, 50, 1],
  ["claude-sonnet-5-5", 2, 10, 0.1],
  ["claude-sonnet-5", 2, 10, 0.2],
  ["claude-sonnet-4-6", 3, 15, 0.3],
  ["claude-haiku-5-5", 0.1, 0.5, 0.01],
  ["claude-haiku-4-5", 1, 5, 0.1],
];

const dotted = (id: string): string => id.replace(/-(\d+)-(\d+)$/, "-$1.$2");

describe("R5-2: every listed Claude model has its price", () => {
  it.each(PRICES)("%s: $%s/$%s, cache read $%s, in every id form", (id, input, output, cacheRead) => {
    const forms = [`anthropic/${id}`, `anthropic/${id}-20261101`, `openrouter/anthropic/${dotted(id)}`, `kilo/anthropic/${dotted(id)}`, `requesty/anthropic/${id}`];
    for (const ref of forms) {
      expect(knownModelPrice(ref), ref).toMatchObject({ inputPer1M: input, outputPer1M: output, cacheReadPer1M: cacheRead, isFree: false });
    }
  });

  it("the cache-read price is what a cached prompt token bills", () => {
    expect(estimateCallCostUsdCached("anthropic/claude-opus-5-5", 1_000_000, 0, 1_000_000)).toBeCloseTo(0.2, 6);
    expect(estimateCallCostUsdCached("anthropic/claude-sonnet-5-5", 1_000_000, 0, 1_000_000)).toBeCloseTo(0.1, 6);
  });

  it("Haiku 5.5 bills a prompt above 100K tokens at $0.50/$2.50", () => {
    expect(estimateCallCostUsdCached("anthropic/claude-haiku-5-5", 100_000, 1_000_000)).toBeCloseTo(0.01 + 0.5, 6);
    expect(estimateCallCostUsdCached("anthropic/claude-haiku-5-5", 200_000, 1_000_000)).toBeCloseTo(0.1 + 2.5, 6);
  });
});

describe("R5-2: a Claude id the table does not list is priced at its family's highest price", () => {
  const ceiling = (ref: string): readonly [number, number] => {
    const profile = modelCostProfile(ref);
    return [profile.inputPer1M, profile.outputPer1M];
  };
  const familyMax = (family: string): readonly [number, number] => {
    const rows = PRICES.filter(([id]) => id.startsWith(`claude-${family}-`));
    return [Math.max(...rows.map((row) => row[1])), Math.max(...rows.map((row) => row[2]))];
  };

  it.each(["fable", "mythos", "opus", "sonnet", "haiku"])("an unlisted %s never costs less than any listed one of its family", (family) => {
    for (const ref of [`anthropic/claude-${family}-9-9`, `openrouter/anthropic/claude-${family}-4.1`, `anthropic/claude-${family}-preview`]) {
      const [input, output] = ceiling(ref);
      const [maxIn, maxOut] = familyMax(family);
      expect(input, ref).toBeGreaterThanOrEqual(maxIn);
      expect(output, ref).toBeGreaterThanOrEqual(maxOut);
      expect(modelCostProfile(ref).isFree).toBe(false);
    }
  });

  it("an Anthropic id of no known family costs at least the most expensive listed Claude model", () => {
    const top = PRICES.reduce((max, row) => Math.max(max, row[2]), 0);
    for (const ref of ["anthropic/claude-nova-1", "anthropic/some-new-model"]) {
      expect(modelCostProfile(ref).outputPer1M, ref).toBeGreaterThanOrEqual(top);
      expect(knownModelPrice(ref), ref).toBeDefined();
    }
  });

  it("a ':free' Claude id on OpenRouter stays free", () => {
    expect(modelCostProfile("openrouter/anthropic/claude-haiku-4.5:free").isFree).toBe(true);
  });
});

describe("R5-2: the Haiku 5.5 long-prompt tier survives live discovery", () => {
  const runtime = async (): Promise<Runtime> => ({
    catalog: await loadCatalogFrom(bundledCatalogDir()),
    config: userConfigSchema.parse({ token: "fv-local-test-token-0123456789" }),
    keys: { ANTHROPIC_API_KEY: { value: "test-anthropic", source: "env" } },
  });
  const listing = { data: [{ id: "claude-haiku-5-5", display_name: "Claude Haiku 5.5", type: "model" }] };

  it.each([
    ["the provider lists it", async () => new Response(JSON.stringify(listing), { status: 200, headers: { "content-type": "application/json" } })],
    ["the list fetch fails (catalog fallback)", async () => new Response("down", { status: 503 })],
  ] as const)("%s", async (_name, reply) => {
    const fetchImpl: FetchLike = async () => reply();
    await discoverAllReadyModels(await runtime(), { fetchImpl });
    expect(estimateCallCostUsdCached("anthropic/claude-haiku-5-5", 200_000, 1_000_000)).toBeCloseTo(0.1 + 2.5, 6);
  });
});
