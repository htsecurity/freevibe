/**
 * Uso y cuotas parity with the TUI's `/uso` (S8-R2-01, P76): the wire carries every fact the panel and its
 * detail show (state with its reason and time, meter basis, reset source, shared scope, per-model states,
 * the served model, limit sources), every catalog provider is listed, and "Actualizar" asks OpenRouter's
 * key endpoint once per minimum gap, only with a key and a running gateway, through the injected fetch.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Provider, Quota } from "../src/catalog/schema.js";
import type { FetchLike } from "../src/gateway/upstream.js";
import type { ProviderUsage } from "../src/usage/types.js";
import { OPENROUTER_KEY_URL } from "../src/usage/openrouter-key.js";
import type { AdminGateway } from "../src/web/admin.js";
import { usageRowWire } from "../src/web/ops/usage.js";
import type { UsageRowWire } from "../src/web/protocol-admin.js";
import { adminCatalog, bootAdmin, dataOf, type AdminRig } from "./helpers/admin-plane.js";
import { useTempHome } from "./helpers/catalog-files.js";
import { keysFor } from "./helpers/fixtures.js";

const NOW = Date.UTC(2026, 11, 8, 12, 0, 0);

const usage = (overrides: Partial<ProviderUsage>): ProviderUsage => ({
  provider: "kilo", name: "Kilo", state: { kind: "ready" }, models: [], meters: [],
  today: { requests: 0, ok: 0, rateLimited: 0, failed: 0, tokensUnknown: 0 }, privacy: "yes", ...overrides,
});

describe("usageRowWire: the TUI panel's facts on the wire", () => {
  it("a resting provider carries its reason and end; an attention one its reason", () => {
    const resting = usageRowWire(usage({ state: { kind: "resting", until: NOW + 60_000, reason: "rate_limited", scope: "provider" } }));
    expect(resting).toMatchObject({ state: "resting", until: NOW + 60_000, reason: "rate_limited" });
    expect(usageRowWire(usage({ state: { kind: "attention", reason: "balance" } }))).toMatchObject({ state: "attention", reason: "balance" });
    expect(usageRowWire(usage({ state: { kind: "exhausted", resetsAt: NOW + 3_600_000 } }))).toMatchObject({ state: "exhausted", until: NOW + 3_600_000 });
  });

  it("meters carry the limit and reset basis, the live time, the quota's scope and reset rule", () => {
    const provider = adminCatalog().providers[0] as Provider;
    const quota: Quota = { id: "free-per-day", unit: "requests", limit: 200, window: "day", reset: { kind: "calendar", timeZone: "UTC" }, scope: "ip", counter: "shared", keyState: "any", basis: "official-docs", sources: ["https://example.com/q"], verifiedAt: "2026-12-04", confidence: "high" };
    const row = usageRowWire(usage({
      meters: [{ quotaId: "free-per-day", unit: "requests", window: "day", used: 3, usedBasis: "live", limit: 200, limitBasis: "live", resetsAt: NOW + 1000, resetBasis: "header", observedAt: NOW, sharedScope: true, counted: { from: NOW, to: NOW, kind: "calendar" } }],
      models: [{ model: "m1", state: { kind: "ready" } }],
      lastAnswer: { requestedModel: "coder", servedModel: "m1", at: NOW },
    }), { ...provider, quotas: [quota] });
    expect(row.meters[0]).toMatchObject({ limitBasis: "live", resetBasis: "header", observedAt: NOW, scope: "ip", resetRule: "calendar-utc", shared: true });
    expect(row).toMatchObject({ models: [{ model: "m1", state: "ready" }], servedModel: "m1", privacy: "yes", published: true, sources: [{ quota: "free-per-day", url: "https://example.com/q" }] });
    expect(row.today.tokensUnknown).toBe(0);
  });

  it("a local provider says whether the last answer stayed on this computer", () => {
    const provider = { ...(adminCatalog().providers[0] as Provider), kind: "local" } as Provider;
    expect(usageRowWire(usage({ privacy: "local" }), provider).local).toEqual({ staysLocal: true });
    expect(usageRowWire(usage({ privacy: "local", lastAnswer: { requestedModel: "x", servedModel: "gpt-oss:120b-cloud", at: NOW } }), provider).local).toEqual({ staysLocal: false });
  });
});

let dir: string;
let home: { cleanup: () => Promise<void> };
let rig: AdminRig | undefined;

beforeEach(async () => {
  home = await useTempHome();
  dir = await mkdtemp(join(tmpdir(), "fv-admin-usage-"));
});
afterEach(async () => {
  await rig?.close();
  rig = undefined;
  await rm(dir, { recursive: true, force: true });
  await home.cleanup();
});

function fakeGateway(recordLive: AdminGateway["usage"]["recordLive"]): AdminGateway {
  const store = { events: () => [], daily: () => [], refresh: () => Promise.resolve(), recordLive };
  return { port: 4381, baseUrl: "http://127.0.0.1:4381/v1", usage: store, cooldowns: { active: () => [] }, reload: () => undefined } as unknown as AdminGateway;
}

function keyEndpoint(): { readonly fetchImpl: FetchLike; readonly urls: () => readonly string[] } {
  let urls: string[] = [];
  const fetchImpl: FetchLike = (url) => {
    urls = [...urls, url];
    return Promise.resolve(new Response(JSON.stringify({ data: { is_free_tier: true, free_model_daily_requests: 50 } }), { status: 200, headers: { "content-type": "application/json" } }));
  };
  return { fetchImpl, urls: () => urls };
}

describe("POST /app/api/usage/refresh (the TUI's `/uso` r)", () => {
  it("lists every catalog provider, idle ones included", async () => {
    rig = await bootAdmin({ dir });
    const rows = dataOf<readonly UsageRowWire[]>(await rig.send("GET", "/app/api/usage"));
    expect(rows.map((row) => row.provider)).toEqual(adminCatalog().providers.map((provider) => provider.id));
  });

  it("asks OpenRouter's key endpoint once and records the daily allowance; a second click inside the gap asks nothing", async () => {
    const endpoint = keyEndpoint();
    const recordLive = vi.fn();
    rig = await bootAdmin({ dir, keys: keysFor("OPENROUTER_API_KEY"), fetchImpl: endpoint.fetchImpl, admin: { gateway: () => fakeGateway(recordLive) } });
    expect((await rig.send("POST", "/app/api/usage/refresh", {})).status).toBe(200);
    expect(endpoint.urls()).toEqual([OPENROUTER_KEY_URL]);
    expect(recordLive).toHaveBeenCalledWith("openrouter", undefined, "openrouter-key", { unit: "requests", window: "day", limit: 50 });
    expect((await rig.send("POST", "/app/api/usage/refresh", {})).status).toBe(200);
    expect(endpoint.urls()).toHaveLength(1);
  });

  it("without an OpenRouter key, or without a running gateway, nothing is asked", async () => {
    const endpoint = keyEndpoint();
    rig = await bootAdmin({ dir, fetchImpl: endpoint.fetchImpl, admin: { gateway: () => fakeGateway(vi.fn()) } });
    expect((await rig.send("POST", "/app/api/usage/refresh", {})).status).toBe(200);
    await rig.close();
    rig = await bootAdmin({ dir, keys: keysFor("OPENROUTER_API_KEY"), fetchImpl: endpoint.fetchImpl });
    expect((await rig.send("POST", "/app/api/usage/refresh", {})).status).toBe(200);
    expect(endpoint.urls()).toEqual([]);
  });
});
