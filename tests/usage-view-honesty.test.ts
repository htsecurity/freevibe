import { describe, expect, it } from "vitest";
import { bundledCatalogDir, loadCatalogFrom } from "../src/catalog/load.js";
import type { Provider } from "../src/catalog/schema.js";
import type { CooldownEntry } from "../src/gateway/cooldown.js";
import { buildMeters, catalogLimitShown } from "../src/usage/meters.js";
import type { Meter, UsageEvent } from "../src/usage/types.js";
import { buildProviderUsage, seenLimits, type ProviderUsageInput } from "../src/usage/view.js";

/**
 * Spec §8.4: the honesty rules, one block per rule. Usage display is the product's core promise:
 * never a number the provider does not publish, estimates marked, unknown stays unknown.
 * These are data-level invariants; S14 tests the same rules at render level.
 */

const bundled = await loadCatalogFrom(bundledCatalogDir());
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const NOW = Date.UTC(2026, 11, 4, 10, 42);
const ZONE = "Europe/Madrid";

function provider(id: string): Provider {
  const found = bundled.providers.find((item) => item.id === id);
  if (!found) throw new Error(`no provider ${id}`);
  return found;
}

function req(p: string, m: string, t: number, o: "ok" | "rate_limited" | "failed" = "ok", tokens?: { pt: number; ct: number }): UsageEvent {
  return { v: 1, k: "req", t, src: "app", p, m, o, ...(tokens ?? {}) };
}

function live(p: string, extra: Partial<Extract<UsageEvent, { k: "live" }>>): UsageEvent {
  return { v: 1, k: "live", t: NOW - MINUTE, p, parser: "groq-ratelimit", unit: "requests", window: "day", ...extra };
}

function input(id: string, overrides: Partial<ProviderUsageInput> = {}): ProviderUsageInput {
  return {
    provider: provider(id),
    availability: { available: true, baseUrl: "https://example.com", apiKey: undefined },
    hasKey: true,
    cooldowns: [],
    events: [],
    daily: [],
    now: NOW,
    timeZone: ZONE,
    ...overrides,
  };
}

/** Busy traffic on every model of every provider: own counts, 429s, failures, no live data. */
function ownTraffic(): UsageEvent[] {
  return bundled.providers.flatMap((item) =>
    item.models.flatMap((model, index) => [
      req(item.id, model.id, NOW - 30 * 1000 - index),
      req(item.id, model.id, NOW - 20 * MINUTE, "rate_limited"),
      req(item.id, model.id, NOW - 3 * HOUR, "failed", { pt: 100, ct: 50 }),
    ]),
  );
}

function allMeters(events: readonly UsageEvent[]): Array<{ provider: Provider; hasKey: boolean; meter: Meter }> {
  return bundled.providers.flatMap((item) =>
    [true, false].flatMap((hasKey) => buildMeters({ provider: item, hasKey, events, daily: [], now: NOW }).map((meter) => ({ provider: item, hasKey, meter }))),
  );
}

describe("rule 1: a fraction X/Y only with a live Y or a qualifying catalog Y", () => {
  it("every catalog Y in the bundled catalog is official, unconditional, for this key state and not low confidence", () => {
    const rows = allMeters(ownTraffic());
    expect(rows.length).toBeGreaterThan(10);
    for (const { provider: item, hasKey, meter } of rows) {
      if (meter.limit === undefined) {
        expect(meter.limitBasis).toBeUndefined();
        continue;
      }
      expect(meter.limitBasis).toBe("catalog");
      const quota = item.quotas.find((q) => q.id === meter.quotaId);
      expect(quota && catalogLimitShown(quota, hasKey)).toBe(true);
      expect(quota?.limit).toBe(meter.limit);
    }
  });

  it("a quota with a human-only condition never becomes a fraction (OpenRouter 50/day, Requesty, Cohere)", () => {
    for (const id of ["openrouter", "requesty", "cohere"]) {
      const conditioned = provider(id).quotas.filter((quota) => quota.condition);
      expect(conditioned.length).toBeGreaterThan(0);
      const meters = buildMeters({ provider: provider(id), hasKey: true, events: [], daily: [], now: NOW });
      for (const quota of conditioned) expect(meters.find((meter) => meter.quotaId === quota.id)?.limit).toBeUndefined();
    }
  });

  it("a staff-only or low-confidence number is never a Y", () => {
    const base = provider("groq");
    const staff = { ...base.quotas[0], basis: "official-staff", confidence: "medium" } as (typeof base.quotas)[number];
    const low = { ...base.quotas[0], id: "low", confidence: "low" } as (typeof base.quotas)[number];
    const meters = buildMeters({ provider: { ...base, quotas: [staff, low] }, hasKey: true, events: [], daily: [], now: NOW });
    expect(meters.every((meter) => meter.limit === undefined)).toBe(true);
  });

  it("a live Y from the key endpoint or headers is shown, and only while fresh", () => {
    const reading = live("openrouter", { parser: "openrouter-key", limit: 1000, t: NOW - MINUTE });
    const meters = buildMeters({ provider: provider("openrouter"), hasKey: true, events: [reading], daily: [], now: NOW });
    expect(meters.filter((meter) => meter.limitBasis === "live")).toEqual([expect.objectContaining({ limit: 1000, usedBasis: "freevibe-only", observedAt: NOW - MINUTE })]);
    const stale = buildMeters({ provider: provider("openrouter"), hasKey: true, events: [reading], daily: [], now: NOW + 25 * HOUR });
    expect(stale.some((meter) => meter.limitBasis === "live")).toBe(false);
  });
});

describe("OpenRouter: a 429 and the key poll right after it (§8.2)", () => {
  const openrouter = provider("openrouter");
  const nextUtcMidnight = Date.UTC(2026, 11, 5);
  const ownRequest = req("openrouter", "x:free", NOW - 5 * MINUTE, "rate_limited");
  const rateLimit = (m?: string, t = NOW - 2000): UsageEvent =>
    live("openrouter", { parser: "openrouter-429", t, limit: 50, remaining: 0, resetsAt: nextUtcMidnight, ...(m !== undefined ? { m } : {}) });
  const keyPoll = live("openrouter", { parser: "openrouter-key", t: NOW - 1000, limit: 50 });

  function dayMeters(events: readonly UsageEvent[]): Meter[] {
    return buildMeters({ provider: openrouter, hasKey: true, events, daily: [], now: NOW }).filter((meter) => meter.window === "day");
  }

  for (const [name, limited] of [
    ["A: the 429 carries no model", rateLimit()],
    ["B: the 429 carries the model", rateLimit("x:free")],
  ] as const) {
    for (const order of ["429 first", "key poll first"] as const) {
      it(`${name} (${order}): the provider's used, «quedan 0» and header reset stay on the 50/day quota only`, () => {
        const events = order === "429 first" ? [ownRequest, limited, keyPoll] : [keyPoll, ownRequest, limited];
        const meters = dayMeters(events);
        expect(meters.find((meter) => meter.quotaId === "free-per-day")).toMatchObject({
          used: 50,
          usedBasis: "live",
          limit: 50,
          limitBasis: "live",
          remaining: 0,
          resetsAt: nextUtcMidnight,
          resetBasis: "header",
          observedAt: limited.t,
        });
        const withCredits = meters.find((meter) => meter.quotaId === "free-per-day-with-credits");
        expect(withCredits).toMatchObject({ used: 1, usedBasis: "freevibe-only", resetBasis: "catalog-calendar" });
        expect(withCredits?.limit).toBeUndefined();
        expect(withCredits?.remaining).toBeUndefined();
        expect(meters.some((meter) => meter.quotaId.startsWith("live-"))).toBe(false);
      });
    }
  }

  it("two 429s for different models on the shared quota: the newest wins, nothing spills onto the other quota", () => {
    for (const events of [[rateLimit("x:free", NOW - 3000), rateLimit("y:free", NOW - 2000)], [rateLimit("y:free", NOW - 2000), rateLimit("x:free", NOW - 3000)]]) {
      const meters = dayMeters(events);
      expect(meters.find((meter) => meter.quotaId === "free-per-day")).toMatchObject({ remaining: 0, observedAt: NOW - 2000 });
      expect(meters.find((meter) => meter.quotaId === "free-per-day-with-credits")?.limit).toBeUndefined();
      expect(meters.some((meter) => meter.quotaId.startsWith("live-"))).toBe(false);
    }
  });

  it("a key reading from before 00:00 UTC is not today's: no live Y, no rolling day meter, one X for the UTC day", () => {
    const now = Date.UTC(2026, 11, 4, 10, 42);
    const beforeReset = live("openrouter", { parser: "openrouter-key", t: Date.UTC(2026, 11, 3, 23, 50), limit: 50 });
    const events = [
      req("openrouter", "x:free", Date.UTC(2026, 11, 3, 22)),
      req("openrouter", "x:free", Date.UTC(2026, 11, 3, 23)),
      req("openrouter", "x:free", now - HOUR),
      beforeReset,
    ];
    const meters = buildMeters({ provider: openrouter, hasKey: true, events, daily: [], now }).filter((meter) => meter.window === "day");
    expect(meters.length).toBeGreaterThan(0);
    expect(meters.some((meter) => meter.quotaId.startsWith("live-"))).toBe(false);
    for (const meter of meters) {
      expect(meter).toMatchObject({ used: 1, usedBasis: "freevibe-only", counted: { kind: "calendar", from: Date.UTC(2026, 11, 4) } });
      expect(meter.limitBasis).not.toBe("live");
    }
  });

  it("a 429 from before 00:00 UTC with a remaining is dropped too, never shown as a rolling meter", () => {
    const now = Date.UTC(2026, 11, 4, 0, 30);
    const old = live("openrouter", { parser: "openrouter-429", t: Date.UTC(2026, 11, 3, 23, 50), limit: 50, remaining: 0, resetsAt: now + HOUR });
    const meters = buildMeters({ provider: openrouter, hasKey: true, events: [old], daily: [], now });
    expect(meters.some((meter) => meter.quotaId.startsWith("live-") || meter.remaining !== undefined)).toBe(false);
  });

  it("a key limit no catalog quota confirms shows on its own, counted exactly like the UTC day quota", () => {
    const other = live("openrouter", { parser: "openrouter-key", t: NOW - 1000, limit: 200 });
    const meters = dayMeters([ownRequest, req("openrouter", "x:free", NOW - 2 * DAY), other]);
    const own = meters.find((meter) => meter.quotaId === "live-requests-day");
    expect(own).toMatchObject({ used: 1, limit: 200, limitBasis: "live", counted: { kind: "calendar", from: Date.UTC(2026, 11, 4) }, resetBasis: "catalog-calendar" });
    expect(new Set(meters.map((meter) => meter.used))).toEqual(new Set([1]));
    for (const id of ["free-per-day", "free-per-day-with-credits"]) expect(meters.find((meter) => meter.quotaId === id)?.limit).toBeUndefined();
  });
});

describe("rule 2: «quedan N» only from a live remaining", () => {
  it("a reading whose remaining exceeds its limit gives no live used and no remaining", () => {
    const inconsistent = live("groq", { m: "openai/gpt-oss-120b", limit: 10, remaining: 50, resetsAt: NOW + HOUR });
    const meters = buildMeters({ provider: provider("groq"), hasKey: true, events: [inconsistent], daily: [], now: NOW });
    for (const meter of meters) {
      expect(meter.used).toBeGreaterThanOrEqual(0);
      expect(meter.usedBasis).not.toBe("live");
      expect(meter.remaining).toBeUndefined();
    }
  });

  it("an inconsistent reading never hides an older consistent one", () => {
    const good = live("groq", { m: "openai/gpt-oss-120b", t: NOW - 2 * MINUTE, limit: 1000, remaining: 600, resetsAt: NOW + HOUR });
    const bad = live("groq", { m: "openai/gpt-oss-120b", t: NOW - MINUTE, limit: 10, remaining: 50, resetsAt: NOW + HOUR });
    const meter = buildMeters({ provider: provider("groq"), hasKey: true, events: [good, bad], daily: [], now: NOW }).find(
      (item) => item.quotaId === "requests-per-day" && item.model === "openai/gpt-oss-120b",
    );
    expect(meter).toMatchObject({ used: 400, usedBasis: "live", remaining: 600, observedAt: NOW - 2 * MINUTE });
  });

  it("a reading from the future is not fresh", () => {
    const future = live("groq", { m: "openai/gpt-oss-120b", t: NOW + MINUTE, limit: 1000, remaining: 10, resetsAt: NOW + HOUR });
    const meters = buildMeters({ provider: provider("groq"), hasKey: true, events: [future], daily: [], now: NOW });
    expect(meters.some((meter) => meter.limitBasis === "live" || meter.remaining !== undefined)).toBe(false);
  });

  it("no meter has a remaining from own counts, however much traffic", () => {
    for (const { meter } of allMeters(ownTraffic())) expect(meter.remaining).toBeUndefined();
  });

  it("a live reading without remaining gives none either", () => {
    const reading = live("openrouter", { parser: "openrouter-key", limit: 50 });
    for (const meter of buildMeters({ provider: provider("openrouter"), hasKey: true, events: [reading], daily: [], now: NOW })) expect(meter.remaining).toBeUndefined();
  });
});

describe("rule 3: every own count is marked as freevibe's, and shared scopes are named", () => {
  it("own counts are never labelled live", () => {
    for (const { meter } of allMeters(ownTraffic())) {
      expect(["freevibe-only", "estimate"]).toContain(meter.usedBasis);
      expect(meter.observedAt).toBeUndefined();
    }
  });

  it("Kilo's hour is shared with the network (scope ip); a per-key quota is not shared", () => {
    const [kilo] = buildMeters({ provider: provider("kilo"), hasKey: false, events: [], daily: [], now: NOW });
    expect(kilo?.sharedScope).toBe(true);
    const base = provider("groq");
    const perKey = { ...base, quotas: [{ ...base.quotas[0], scope: "key" }] } as Provider;
    expect(buildMeters({ provider: perKey, hasKey: true, events: [], daily: [], now: NOW }).every((meter) => !meter.sharedScope)).toBe(true);
  });
});

describe("rule 4: estimates are marked; unknown stays unknown, never 0", () => {
  it("Cloudflare neurons are always an estimate", () => {
    for (const { meter } of allMeters(ownTraffic()).filter((row) => row.meter.unit === "neurons")) expect(meter.usedBasis).toBe("estimate");
  });

  it("today's tokens are absent when no answer reported them, and the unreported answers are counted", () => {
    const view = buildProviderUsage(input("kilo", { events: [req("kilo", "kilo-auto/free", NOW - MINUTE), req("kilo", "kilo-auto/free", NOW - 2 * MINUTE)] }));
    expect(view.today.tokens).toBeUndefined();
    expect(view.today.tokensUnknown).toBe(2);
    const mixed = buildProviderUsage(
      input("kilo", { events: [req("kilo", "kilo-auto/free", NOW - MINUTE), req("kilo", "kilo-auto/free", NOW - 2 * MINUTE, "ok", { pt: 10, ct: 5 })] }),
    );
    expect(mixed.today).toMatchObject({ tokens: 15, tokensUnknown: 1 });
  });

  it("answers that reported no tokens never become «~0 tokens» or «~0 neuronas»: the meter is left out", () => {
    const groqEvents = [req("groq", "openai/gpt-oss-120b", NOW - 10_000), req("groq", "openai/gpt-oss-120b", NOW - 5_000)];
    const groqMeters = buildMeters({ provider: provider("groq"), hasKey: true, events: groqEvents, daily: [], now: NOW });
    expect(groqMeters.filter((meter) => meter.unit === "tokens" && meter.model === "openai/gpt-oss-120b")).toEqual([]);
    expect(groqMeters.find((meter) => meter.unit === "requests" && meter.window === "minute" && meter.model === "openai/gpt-oss-120b")?.used).toBe(2);
    const cloudflare = provider("cloudflare");
    const unpriced = cloudflare.models.find((model) => !model.cost)?.id ?? "unpriced-model";
    const cfEvents = [req("cloudflare", unpriced, NOW - 1000, "ok", { pt: 500, ct: 500 })];
    const cfMeters = buildMeters({ provider: cloudflare, hasKey: true, events: cfEvents, daily: [], now: NOW });
    expect(cfMeters.some((meter) => meter.unit === "neurons")).toBe(false);
    for (const { meter } of allMeters(ownTraffic().filter((event) => event.k !== "req" || event.pt === undefined))) {
      if (meter.used === 0) expect(meter.unit === "requests" || meter.unit === "calls").toBe(true);
    }
  });

  it("with no traffic at all, 0 is a true count and the meter stays", () => {
    const meters = buildMeters({ provider: provider("cloudflare"), hasKey: true, events: [], daily: [], now: NOW });
    expect(meters.find((meter) => meter.unit === "neurons")).toMatchObject({ used: 0, usedBasis: "estimate", limit: 10000 });
  });

  it("a provider without a published quota gets no invented meter", () => {
    for (const id of ["gemini", "nvidia", "zai", "ollama"]) {
      expect(buildMeters({ provider: provider(id), hasKey: true, events: ownTraffic(), daily: [], now: NOW })).toEqual([]);
    }
  });
});

describe("rule 5: every reset names its source", () => {
  it("a reset time always carries its basis; rolling and unpublished resets claim no time", () => {
    for (const { provider: item, meter } of allMeters(ownTraffic())) {
      expect(meter.resetsAt === undefined).toBe(meter.resetBasis === undefined);
      const quota = item.quotas.find((q) => q.id === meter.quotaId);
      if (quota?.reset.kind !== "calendar") expect(meter.resetsAt).toBeUndefined();
      else expect(meter.resetBasis).toBe("catalog-calendar");
    }
  });

  it("a header reset is labelled as such", () => {
    const reading = live("groq", { m: "openai/gpt-oss-120b", limit: 1000, remaining: 10, resetsAt: NOW + HOUR });
    const meter = buildMeters({ provider: provider("groq"), hasKey: true, events: [reading], daily: [], now: NOW }).find((item) => item.limitBasis === "live");
    expect(meter).toMatchObject({ resetsAt: NOW + HOUR, resetBasis: "header" });
  });
});

describe("rule 6: «en pausa hasta» and «agotado, vuelve» never mix", () => {
  const pause: CooldownEntry = { key: "p:groq", until: NOW + 5 * MINUTE, reason: "rate_limited" };
  const exhausted: UsageEvent = { v: 1, k: "bench", t: NOW - MINUTE, p: "groq", until: NOW + 2 * HOUR, reason: "rate_limited", exhausted: true, resetsAt: NOW + 2 * HOUR };

  it("our own cooldown is resting, with our until and no provider reset", () => {
    expect(buildProviderUsage(input("groq", { cooldowns: [pause] })).state).toEqual({ kind: "resting", until: pause.until, reason: "rate_limited", scope: "provider" });
  });

  it("a provider-stated reset is exhausted, with the provider's time", () => {
    expect(buildProviderUsage(input("groq", { events: [exhausted], cooldowns: [pause] })).state).toEqual({ kind: "exhausted", resetsAt: NOW + 2 * HOUR });
  });

  it("our own bench (exhausted: false) with a cooldown is resting, never exhausted", () => {
    const ownBench: UsageEvent = { v: 1, k: "bench", t: NOW - MINUTE, p: "groq", until: NOW + 2 * HOUR, reason: "rate_limited", exhausted: false };
    const modelBench: UsageEvent = { ...ownBench, m: "openai/gpt-oss-20b" };
    const modelPause: CooldownEntry = { key: "m:groq/openai/gpt-oss-20b", until: NOW + 2 * HOUR, reason: "rate_limited" };
    const view = buildProviderUsage(input("groq", { events: [ownBench, modelBench], cooldowns: [pause, modelPause] }));
    expect(view.state).toEqual({ kind: "resting", until: pause.until, reason: "rate_limited", scope: "provider" });
    expect(view.models.every((item) => item.state.kind !== "exhausted")).toBe(true);
    const modelOnly = buildProviderUsage(input("groq", { events: [modelBench], cooldowns: [modelPause] }));
    expect(modelOnly.models.find((item) => item.model === "openai/gpt-oss-20b")?.state).toMatchObject({ kind: "resting", scope: "model" });
  });

  it("an exhaustion whose reset passed no longer shows", () => {
    expect(buildProviderUsage(input("groq", { events: [exhausted], now: NOW + 3 * HOUR })).state).toEqual({ kind: "ready" });
  });

  it("per-model pauses stay on the model", () => {
    const view = buildProviderUsage(input("groq", { cooldowns: [{ key: "m:groq/openai/gpt-oss-20b", until: NOW + MINUTE, reason: "timeout" }] }));
    expect(view.state).toEqual({ kind: "ready" });
    expect(view.models).toEqual([{ model: "openai/gpt-oss-20b", state: { kind: "resting", until: NOW + MINUTE, reason: "timeout", scope: "model", model: "openai/gpt-oss-20b" } }]);
  });
});

describe("rule 7: failed and rate-limited attempts count", () => {
  it("in today's numbers and in the meters", () => {
    const events = [req("kilo", "kilo-auto/free", NOW - MINUTE, "failed"), req("kilo", "kilo-auto/free", NOW - 2 * MINUTE, "rate_limited"), req("kilo", "kilo-auto/free", NOW - 3 * MINUTE)];
    const view = buildProviderUsage(input("kilo", { hasKey: false, events }));
    expect(view.today).toMatchObject({ requests: 3, ok: 1, rateLimited: 1, failed: 1 });
    expect(view.meters[0]?.used).toBe(3);
  });
});

describe("rule 8: the served model is shown, not the requested alias", () => {
  it("a newer router answer (the daemon has no tap) wins over an old tap, without borrowing its served model", () => {
    const oldTap: UsageEvent = { v: 1, k: "tok", t: NOW - 2 * HOUR, p: "kilo", m: "kilo-auto/free", served: "old/model" };
    const view = buildProviderUsage(input("kilo", { events: [oldTap, req("kilo", "kilo-auto/other", NOW - MINUTE)] }));
    expect(view.lastAnswer).toEqual({ requestedModel: "kilo-auto/other", at: NOW - MINUTE });
    const sameModelLongAgo = buildProviderUsage(input("kilo", { events: [oldTap, req("kilo", "kilo-auto/free", NOW - MINUTE)] }));
    expect(sameModelLongAgo.lastAnswer).toEqual({ requestedModel: "kilo-auto/free", at: NOW - MINUTE });
  });

  it("a router answer recorded right after the tap of the same answer keeps the served model", () => {
    const tap: UsageEvent = { v: 1, k: "tok", t: NOW - MINUTE - 2000, p: "kilo", m: "kilo-auto/free", served: "reflection/beam-contributor" };
    const view = buildProviderUsage(input("kilo", { events: [tap, req("kilo", "kilo-auto/free", NOW - MINUTE), req("kilo", "kilo-auto/free", NOW - 30 * MINUTE, "failed")] }));
    expect(view.lastAnswer).toEqual({ requestedModel: "kilo-auto/free", servedModel: "reflection/beam-contributor", at: NOW - MINUTE });
  });

  it("lastAnswer keeps both, from the tap", () => {
    const tap: UsageEvent = { v: 1, k: "tok", t: NOW - MINUTE, p: "kilo", m: "kilo-auto/free", served: "reflection/beam-contributor" };
    expect(buildProviderUsage(input("kilo", { events: [req("kilo", "kilo-auto/free", NOW - MINUTE), tap] })).lastAnswer).toEqual({
      requestedModel: "kilo-auto/free",
      servedModel: "reflection/beam-contributor",
      at: NOW - MINUTE,
    });
  });
});

describe("rule 9: a limit is never inferred from our own 429s", () => {
  it("any number of 429s on a provider with no published quota gives no limit", () => {
    const events = Array.from({ length: 40 }, (_, index) => req("gemini", "gemini-x", NOW - index * 1000, "rate_limited"));
    const view = buildProviderUsage(input("gemini", { events }));
    expect(view.meters).toEqual([]);
    expect(view.today.rateLimited).toBe(40);
  });

  it("a quota value from an error body is a «límite visto», never the Y of a fraction", () => {
    const body = live("gemini", { parser: "google-rpc", limit: 250, t: NOW - 30 * MINUTE });
    expect(buildMeters({ provider: provider("gemini"), hasKey: true, events: [body], daily: [], now: NOW })).toEqual([]);
    const groqBody = live("groq", { parser: "google-rpc", m: "openai/gpt-oss-120b", limit: 7 });
    expect(buildMeters({ provider: provider("groq"), hasKey: true, events: [groqBody], daily: [], now: NOW }).some((meter) => meter.limit === 7)).toBe(false);
    expect(seenLimits([body], "gemini", NOW)).toEqual([{ unit: "requests", window: "day", limit: 250, observedAt: NOW - 30 * MINUTE }]);
  });

  it("header and key readings are a live Y, never a «límite visto»", () => {
    const header = live("groq", { m: "openai/gpt-oss-120b", limit: 1000, remaining: 10, resetsAt: NOW + HOUR });
    const key = live("openrouter", { parser: "openrouter-key", limit: 50 });
    const rateLimit = live("openrouter", { parser: "openrouter-429", limit: 50, remaining: 0, resetsAt: NOW + HOUR });
    expect(seenLimits([header], "groq", NOW)).toEqual([]);
    expect(seenLimits([key, rateLimit], "openrouter", NOW)).toEqual([]);
  });
});

describe("Kilo keyState", () => {
  it("without a key: X/200 for the last hour, shared with the network", () => {
    const [meter] = buildMeters({ provider: provider("kilo"), hasKey: false, events: [req("kilo", "kilo-auto/free", NOW - MINUTE)], daily: [], now: NOW });
    expect(meter).toMatchObject({ quotaId: "free-per-hour", used: 1, limit: 200, limitBasis: "catalog", window: "hour", sharedScope: true, counted: { kind: "rolling" } });
  });

  it("with a key: the count alone, no Y (signed-in has no published number)", () => {
    const [meter] = buildMeters({ provider: provider("kilo"), hasKey: true, events: [req("kilo", "kilo-auto/free", NOW - MINUTE)], daily: [], now: NOW });
    expect(meter).toMatchObject({ quotaId: "free-per-hour", used: 1, usedBasis: "freevibe-only" });
    expect(meter?.limit).toBeUndefined();
  });
});

describe("provider states", () => {
  it("readiness comes first", () => {
    expect(buildProviderUsage(input("groq", { availability: { available: false, reason: "disabled" } })).state).toEqual({ kind: "disabled" });
    expect(buildProviderUsage(input("groq", { availability: { available: false, reason: "missing_key", missing: "GROQ_API_KEY" } })).state).toEqual({ kind: "no-key" });
    expect(buildProviderUsage(input("ollama", { local: { running: false } })).state).toEqual({ kind: "not-running" });
    expect(buildProviderUsage(input("ollama", { local: { running: true } })).state).toEqual({ kind: "no-local-model" });
    expect(buildProviderUsage(input("groq", { cooldowns: [{ key: "p:groq", until: NOW + HOUR, reason: "auth" }] })).state).toEqual({ kind: "attention", reason: "auth" });
  });

  it("privacy comes from the catalog; local is local unless the model is an Ollama cloud model", () => {
    expect(buildProviderUsage(input("kilo")).privacy).toBe("yes");
    expect(buildProviderUsage(input("cloudflare")).privacy).toBe("no");
    expect(buildProviderUsage(input("ollama", { local: { running: true, model: "qwen3.5:latest" } })).privacy).toBe("local");
    expect(buildProviderUsage(input("ollama", { local: { running: true, model: "gpt-oss:120b-cloud" } })).privacy).toBe("leaves-machine");
  });

  it("today is the user's local day", () => {
    const beforeMidnight = Date.UTC(2026, 11, 3, 22, 59);
    const view = buildProviderUsage(input("kilo", { events: [req("kilo", "kilo-auto/free", beforeMidnight), req("kilo", "kilo-auto/free", NOW - MINUTE)] }));
    expect(view.today.requests).toBe(1);
  });
});
