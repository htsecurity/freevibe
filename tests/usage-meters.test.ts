import { describe, expect, it } from "vitest";
import { bundledCatalogDir, loadCatalogFrom } from "../src/catalog/load.js";
import { quotaSchema, type Provider, type Quota } from "../src/catalog/schema.js";
import { buildMeters, isLiveFresh, quotaWindow, type DailyAggregate } from "../src/usage/meters.js";
import type { UsageEvent } from "../src/usage/types.js";

const bundled = await loadCatalogFrom(bundledCatalogDir());
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const NOW = Date.UTC(2026, 11, 4, 10, 42);

function provider(id: string): Provider {
  const found = bundled.providers.find((item) => item.id === id);
  if (!found) throw new Error(`no provider ${id}`);
  return found;
}

function quota(overrides: Partial<Quota>): Quota {
  return quotaSchema.parse({
    id: "q",
    unit: "requests",
    limit: 100,
    window: "day",
    reset: { kind: "calendar", timeZone: "UTC" },
    scope: "key",
    counter: "shared",
    basis: "official-docs",
    sources: ["https://example.com/limits"],
    verifiedAt: "2026-12-04",
    confidence: "high",
    ...overrides,
  });
}

function req(p: string, m: string, t: number, o: "ok" | "rate_limited" | "failed" = "ok", tokens?: { pt: number; ct: number }): UsageEvent {
  return { v: 1, k: "req", t, src: "app", p, m, o, ...(tokens ?? {}) };
}

describe("windows", () => {
  it("rolling 60 s and 60 min windows", () => {
    expect(quotaWindow({ window: "minute", reset: { kind: "rolling" } }, NOW)).toMatchObject({ from: NOW - MINUTE, to: NOW, kind: "rolling" });
    expect(quotaWindow({ window: "hour", reset: { kind: "unspecified" } }, NOW)).toMatchObject({ from: NOW - HOUR, kind: "rolling" });
  });

  it("calendar days in UTC and Pacific time, with their documented reset", () => {
    expect(quotaWindow({ window: "day", reset: { kind: "calendar", timeZone: "UTC" } }, NOW)).toMatchObject({
      from: Date.UTC(2026, 11, 4),
      kind: "calendar",
      resetsAt: Date.UTC(2026, 11, 5),
    });
    expect(quotaWindow({ window: "day", reset: { kind: "calendar", timeZone: "America/Los_Angeles" } }, NOW)).toMatchObject({
      from: Date.UTC(2026, 11, 4, 8),
      resetsAt: Date.UTC(2026, 11, 5, 8),
    });
  });

  it("a day quota with a rolling or unpublished reset counts the last 24 h and claims no reset time", () => {
    for (const reset of [{ kind: "rolling" as const }, { kind: "unspecified" as const }]) {
      const range = quotaWindow({ window: "day", reset }, NOW);
      expect(range).toMatchObject({ from: NOW - DAY, kind: "rolling" });
      expect(range.resetsAt).toBeUndefined();
    }
  });

  it("monthly windows: the last 30 UTC days, or the calendar month", () => {
    expect(quotaWindow({ window: "month", reset: { kind: "unspecified" } }, NOW)).toMatchObject({ from: Date.UTC(2026, 10, 5), source: "daily", kind: "rolling" });
    expect(quotaWindow({ window: "month", reset: { kind: "calendar", timeZone: "UTC" } }, NOW)).toMatchObject({ from: Date.UTC(2026, 11, 1), approximate: false });
    expect(quotaWindow({ window: "month", reset: { kind: "calendar", timeZone: "America/Los_Angeles" } }, NOW)).toMatchObject({ approximate: true });
  });
});

describe("counting", () => {
  it("counts every attempt in the window and nothing outside it", () => {
    const kilo = provider("kilo");
    const events = [req("kilo", "kilo-auto/free", NOW - 2 * HOUR), req("kilo", "kilo-auto/free", NOW - 30 * MINUTE, "rate_limited"), req("kilo", "kilo-auto/free", NOW - MINUTE, "failed"), req("groq", "x", NOW)];
    const [meter] = buildMeters({ provider: kilo, hasKey: false, events, daily: [], now: NOW });
    expect(meter).toMatchObject({ quotaId: "free-per-hour", used: 2, usedBasis: "freevibe-only", limit: 200, limitBasis: "catalog", sharedScope: true });
  });

  it("each-model counters give one meter per model, busiest first", () => {
    const groq = provider("groq");
    const events = [req("groq", "qwen/qwen3.8-27b", NOW - 10_000), req("groq", "qwen/qwen3.8-27b", NOW - 5_000)];
    const meters = buildMeters({ provider: groq, hasKey: true, events, daily: [], now: NOW }).filter((meter) => meter.quotaId === "requests-per-minute");
    expect(meters.map((meter) => meter.model)).toEqual(["qwen/qwen3.8-27b", "openai/gpt-oss-120b", "openai/gpt-oss-20b"]);
    expect(meters[0]).toMatchObject({ used: 2, limit: 30 });
  });

  it("a monthly quota is counted from the daily aggregates", () => {
    const cohere = provider("cohere");
    const daily: DailyAggregate[] = [
      { day: "2026-11-04", provider: "cohere", model: "m", requests: 500, ok: 500, rateLimited: 0, failed: 0, promptTokens: 0, completionTokens: 0, tokenReports: 0 },
      { day: "2026-11-20", provider: "cohere", model: "m", requests: 12, ok: 12, rateLimited: 0, failed: 0, promptTokens: 0, completionTokens: 0, tokenReports: 0 },
      { day: "2026-12-04", provider: "cohere", model: "m", requests: 3, ok: 3, rateLimited: 0, failed: 0, promptTokens: 0, completionTokens: 0, tokenReports: 0 },
    ];
    const meter = buildMeters({ provider: cohere, hasKey: true, events: [], daily, now: NOW }).find((item) => item.quotaId === "trial-per-month");
    expect(meter).toMatchObject({ used: 15, window: "month" });
  });

  it("a with-key quota shows its catalog Y only when a key is configured", () => {
    const withKey: Provider = { ...provider("groq"), quotas: [quota({ id: "signed-in", keyState: "with-key" })] };
    const events = [req("groq", "a", NOW - MINUTE)];
    expect(buildMeters({ provider: withKey, hasKey: true, events, daily: [], now: NOW })[0]).toMatchObject({ used: 1, limit: 100, limitBasis: "catalog" });
    const without = buildMeters({ provider: withKey, hasKey: false, events, daily: [], now: NOW })[0];
    expect(without).toMatchObject({ used: 1, usedBasis: "freevibe-only" });
    expect(without?.limit).toBeUndefined();
  });

  it("a calendar month outside UTC is counted from UTC days, so its count is an estimate", () => {
    const pacificMonth: Provider = { ...provider("cohere"), quotas: [quota({ id: "pacific-month", window: "month", reset: { kind: "calendar", timeZone: "America/Los_Angeles" } })] };
    const utcMonth: Provider = { ...provider("cohere"), quotas: [quota({ id: "utc-month", window: "month", reset: { kind: "calendar", timeZone: "UTC" } })] };
    const daily: DailyAggregate[] = [{ day: "2026-12-02", provider: "cohere", model: "m", requests: 7, ok: 7, rateLimited: 0, failed: 0, promptTokens: 0, completionTokens: 0, tokenReports: 0 }];
    expect(buildMeters({ provider: pacificMonth, hasKey: true, events: [], daily, now: NOW })[0]).toMatchObject({ used: 7, usedBasis: "estimate", resetBasis: "catalog-calendar" });
    expect(buildMeters({ provider: utcMonth, hasKey: true, events: [], daily, now: NOW })[0]).toMatchObject({ used: 7, usedBasis: "freevibe-only" });
  });

  it("tokens are an estimate when some answers reported none", () => {
    const tokensQuota: Provider = { ...provider("groq"), quotas: [quota({ id: "tpd", unit: "tokens", window: "day", counter: "shared" })] };
    const complete = [req("groq", "a", NOW - 1000, "ok", { pt: 10, ct: 5 })];
    expect(buildMeters({ provider: tokensQuota, hasKey: true, events: complete, daily: [], now: NOW })[0]).toMatchObject({ used: 15, usedBasis: "freevibe-only" });
    const partial = [...complete, req("groq", "a", NOW - 500)];
    expect(buildMeters({ provider: tokensQuota, hasKey: true, events: partial, daily: [], now: NOW })[0]).toMatchObject({ used: 15, usedBasis: "estimate" });
    const tapped: UsageEvent[] = [...partial, { v: 1, k: "tok", t: NOW - 400, p: "groq", m: "a", pt: 1, ct: 1 }];
    expect(buildMeters({ provider: tokensQuota, hasKey: true, events: tapped, daily: [], now: NOW })[0]).toMatchObject({ used: 17, usedBasis: "freevibe-only" });
  });

  it("Cloudflare neurons are estimated from tokens and each model's published cost", () => {
    const cloudflare = provider("cloudflare");
    const model = cloudflare.models.find((item) => item.cost);
    if (!model?.cost) throw new Error("no priced model");
    const events = [req("cloudflare", model.id, NOW - 1000, "ok", { pt: 1_000_000, ct: 0 })];
    const meter = buildMeters({ provider: cloudflare, hasKey: true, events, daily: [], now: NOW }).find((item) => item.unit === "neurons");
    expect(meter).toMatchObject({ used: Math.round(model.cost.perMillionInput), usedBasis: "estimate", limit: 10000, resetBasis: "catalog-calendar", resetsAt: Date.UTC(2026, 11, 5) });
  });
});

describe("live readings", () => {
  const groq = provider("groq");
  const live = (t: number, extra: Partial<Extract<UsageEvent, { k: "live" }>> = {}): Extract<UsageEvent, { k: "live" }> => ({
    v: 1,
    k: "live",
    t,
    p: "groq",
    m: "openai/gpt-oss-120b",
    parser: "groq-ratelimit",
    unit: "requests",
    window: "day",
    limit: 1000,
    remaining: 588,
    resetsAt: t + 3 * HOUR,
    ...extra,
  });

  it("a fresh header reading wins: the provider's own used, limit, remaining and reset", () => {
    const meter = buildMeters({ provider: groq, hasKey: true, events: [live(NOW - 2 * MINUTE)], daily: [], now: NOW }).find(
      (item) => item.quotaId === "requests-per-day" && item.model === "openai/gpt-oss-120b",
    );
    expect(meter).toMatchObject({ used: 412, usedBasis: "live", limit: 1000, limitBasis: "live", remaining: 588, resetBasis: "header", observedAt: NOW - 2 * MINUTE });
  });

  it("is dropped when its reset passes", () => {
    const expired = live(NOW - 4 * HOUR);
    expect(isLiveFresh(expired, NOW)).toBe(false);
    const meter = buildMeters({ provider: groq, hasKey: true, events: [expired], daily: [], now: NOW }).find(
      (item) => item.quotaId === "requests-per-day" && item.model === "openai/gpt-oss-120b",
    );
    expect(meter).toMatchObject({ usedBasis: "freevibe-only", limitBasis: "catalog" });
    expect(meter?.remaining).toBeUndefined();
  });

  it("without a reset, expires after one window length", () => {
    const noReset = live(NOW - 30 * 1000, { window: "minute", unit: "tokens", resetsAt: undefined });
    expect(isLiveFresh(noReset, NOW)).toBe(true);
    expect(isLiveFresh(noReset, NOW + MINUTE)).toBe(false);
  });

  it("for a calendar window, must be observed after the last reset", () => {
    const reading = live(Date.UTC(2026, 11, 3, 23, 50), { resetsAt: undefined });
    expect(isLiveFresh(reading, NOW)).toBe(true);
    expect(isLiveFresh(reading, NOW, { from: Date.UTC(2026, 11, 4), kind: "calendar" })).toBe(false);
  });

  it("a reading no quota describes still shows as the provider sent it", () => {
    const bare: Provider = { ...groq, quotas: [] };
    const meters = buildMeters({ provider: bare, hasKey: true, events: [live(NOW - MINUTE)], daily: [], now: NOW });
    expect(meters).toEqual([expect.objectContaining({ quotaId: "live-requests-day", used: 412, limit: 1000, limitBasis: "live", resetBasis: "header" })]);
  });
});
