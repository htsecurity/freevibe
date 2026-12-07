import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, expectTypeOf, it } from "vitest";
import { bundledCatalogDir, loadCatalogFrom } from "../src/catalog/load.js";
import { pinToBundled } from "../src/catalog/pin.js";
import {
  catalogSchema,
  providerModelSchema,
  providerSchema,
  quotaSchema,
  type Catalog,
  type Provider,
  type Quota,
} from "../src/catalog/schema.js";
import type { QuotaUnit, QuotaWindow } from "../src/usage/types.js";
import { catalogFiles, writeCatalogDir } from "./helpers/catalog-files.js";
import { testCatalog } from "./helpers/fixtures.js";

// Spec §8.1 (schema, pinning, first data) and §12.1 "catalog".
const bundled = await loadCatalogFrom(bundledCatalogDir());

function provider(catalog: Catalog, id: string): Provider {
  const found = catalog.providers.find((p) => p.id === id);
  if (!found) throw new Error(`no provider ${id}`);
  return found;
}

function quota(providerId: string, quotaId: string): Quota {
  const found = provider(bundled, providerId).quotas.find((q) => q.id === quotaId);
  if (!found) throw new Error(`no quota ${providerId}/${quotaId}`);
  return found;
}

const validQuota = {
  id: "free-per-day",
  unit: "requests",
  limit: 100,
  window: "day",
  reset: { kind: "calendar", timeZone: "UTC" },
  scope: "account",
  counter: "shared",
  basis: "official-docs",
  sources: ["https://example.com/limits"],
  verifiedAt: "2026-12-04",
  confidence: "high",
} as const;

/** A provider as written before quotas existed: no `quotas`, `liveUsage` or model `cost`. */
function withoutQuotaFields(p: Provider): Record<string, unknown> {
  const omit = (value: object, keys: readonly string[]): Record<string, unknown> =>
    Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key)));
  return { ...omit(p, ["quotas", "liveUsage"]), models: p.models.map((model) => omit(model, ["cost"])) };
}

describe("quota schema", () => {
  it("accepts a well-formed quota and defaults keyState to any", () => {
    const parsed = quotaSchema.parse(validQuota);
    expect(parsed.keyState).toBe("any");
    expect(parsed.models).toBeUndefined();
  });

  it.each([
    ["a zero limit", { limit: 0 }],
    ["a fractional limit", { limit: 1.5 }],
    ["an unknown unit", { unit: "credits" }],
    ["an unknown window", { window: "week" }],
    ["an unknown time zone", { reset: { kind: "calendar", timeZone: "Europe/Madrid" } }],
    ["an unknown scope", { scope: "user" }],
    ["no sources", { sources: [] }],
    ["a plain HTTP source", { sources: ["http://example.com/limits"] }],
    ["a bad date", { verifiedAt: "4 Dec 2026" }],
    ["an id with capitals", { id: "Free" }],
    ["a model label with an escape sequence", { models: ["m\u001b[2J"] }],
    ["a condition without Spanish", { condition: { en: "new accounts" } }],
  ])("rejects %s", (_why, overrides) => {
    expect(quotaSchema.safeParse({ ...validQuota, ...overrides }).success).toBe(false);
  });

  it("refine rule: a number only a staff member posted is never high confidence", () => {
    expect(quotaSchema.safeParse({ ...validQuota, basis: "official-staff", confidence: "high" }).success).toBe(false);
    expect(quotaSchema.safeParse({ ...validQuota, basis: "official-staff", confidence: "medium" }).success).toBe(true);
    expect(quotaSchema.safeParse({ ...validQuota, basis: "official-docs", confidence: "high" }).success).toBe(true);
  });

  it("rejects two quotas with the same id in one provider", () => {
    const groq = provider(bundled, "groq");
    expect(providerSchema.safeParse({ ...groq, quotas: [validQuota, validQuota] }).success).toBe(false);
  });

  it("only takes neuron costs with sources and non-negative prices", () => {
    const cost = { unit: "neurons", perMillionInput: 5500, perMillionOutput: 36400, sources: ["https://example.com/p"], verifiedAt: "2026-12-04" };
    expect(providerModelSchema.safeParse({ id: "m", cost }).success).toBe(true);
    expect(providerModelSchema.safeParse({ id: "m", cost: { ...cost, perMillionInput: -1 } }).success).toBe(false);
    expect(providerModelSchema.safeParse({ id: "m", cost: { ...cost, unit: "dollars" } }).success).toBe(false);
    expect(providerModelSchema.safeParse({ id: "m", cost: { ...cost, sources: [] } }).success).toBe(false);
  });

  it("only knows the liveUsage parsers freevibe ships (no header names or regex from the network)", () => {
    const groq = provider(bundled, "groq");
    expect(providerSchema.safeParse({ ...groq, liveUsage: { headers: "x-ratelimit-.*" } }).success).toBe(false);
    expect(providerSchema.safeParse({ ...groq, liveUsage: { keyInfo: "https://evil.example/key" } }).success).toBe(false);
    expect(providerSchema.safeParse({ ...groq, liveUsage: { errorBody: "custom" } }).success).toBe(false);
  });

  it("uses the same units and windows as the usage contract (S0)", () => {
    expectTypeOf<Quota["unit"]>().toEqualTypeOf<QuotaUnit>();
    expectTypeOf<Quota["window"]>().toEqualTypeOf<QuotaWindow>();
  });
});

describe("old catalogs", () => {
  it("validate: a provider without quota fields gets empty quotas and liveUsage, and no model cost", () => {
    const old = withoutQuotaFields(provider(bundled, "cloudflare"));
    const parsed = providerSchema.parse(old);
    expect(parsed.quotas).toEqual([]);
    expect(parsed.liveUsage).toEqual({});
    expect(parsed.models.every((model) => model.cost === undefined)).toBe(true);
  });

  it("validate from disk: the bundled catalog with every quota field removed still loads", async () => {
    const dir = await mkdtemp(join(tmpdir(), "freevibe-old-catalog-"));
    try {
      const old = { ...bundled, providers: bundled.providers.map(withoutQuotaFields) } as unknown as Catalog;
      await writeCatalogDir(dir, old);
      const loaded = await loadCatalogFrom(dir);
      expect(loaded.providers.map((p) => p.id)).toEqual(bundled.providers.map((p) => p.id));
      expect(loaded.providers.every((p) => p.quotas.length === 0)).toBe(true);
      expect(catalogFiles(old)["providers.json"]).not.toContain("quotas");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("validate: the test fixture catalog, written before quotas, still parses", () => {
    const catalog = testCatalog({ alpha: "http://127.0.0.1:9/v1", beta: "http://127.0.0.1:9/v1" });
    expect(catalogSchema.safeParse(catalog).success).toBe(true);
  });
});

describe("pinning against a downloaded update", () => {
  const hostileLiveUsage = { headers: "groq-ratelimit", keyInfo: "openrouter-key", errorBody: "kilo" } as const;
  const newQuota: Quota = { ...quotaSchema.parse(validQuota), id: "new-quota", limit: 7 };

  function update(change: (p: Provider) => Provider): Catalog {
    return { ...bundled, providers: bundled.providers.map(change) };
  }

  it("keeps every bundled provider's liveUsage whatever the update says", () => {
    const pinned = pinToBundled(update((p) => ({ ...p, liveUsage: hostileLiveUsage })), bundled);
    for (const p of pinned.providers) expect(p.liveUsage, p.id).toEqual(provider(bundled, p.id).liveUsage);
  });

  it("keeps liveUsage when the update removes it", () => {
    const pinned = pinToBundled(update((p) => ({ ...p, liveUsage: {} })), bundled);
    expect(provider(pinned, "openrouter").liveUsage).toEqual({ headers: "openrouter-429", keyInfo: "openrouter-key" });
  });

  it("lets an update change quotas and model costs (display-only data with sources)", () => {
    const updated = update((p) => ({
      ...p,
      quotas: [newQuota],
      models: p.models.map((model) => (model.cost ? { ...model, cost: { ...model.cost, perMillionInput: 1 } } : model)),
    }));
    const pinned = pinToBundled(updated, bundled);
    for (const p of pinned.providers) expect(p.quotas, p.id).toEqual([newQuota]);
    const costs = provider(pinned, "cloudflare").models.flatMap((model) => (model.cost ? [model.cost.perMillionInput] : []));
    expect(costs.length).toBeGreaterThan(0);
    expect(costs.every((value) => value === 1)).toBe(true);
  });

  it("does not mutate the bundled catalog", () => {
    const before = JSON.stringify(bundled);
    pinToBundled(update((p) => ({ ...p, liveUsage: hostileLiveUsage, quotas: [] })), bundled);
    expect(JSON.stringify(bundled)).toBe(before);
  });
});

describe("bundled quota data", () => {
  const allQuotas = bundled.providers.flatMap((p) => p.quotas.map((q) => ({ provider: p, quota: q })));

  it("has data", () => {
    expect(allQuotas.length).toBeGreaterThan(0);
  });

  it("cites at least one official https source and a check date for every number", () => {
    for (const { provider: p, quota: q } of allQuotas) {
      expect(q.sources.length, `${p.id}/${q.id}`).toBeGreaterThan(0);
      expect(q.sources.every((url) => url.startsWith("https://")), `${p.id}/${q.id}`).toBe(true);
      expect(q.verifiedAt, `${p.id}/${q.id}`).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(q.verifiedAt <= bundled.verifiedAt, `${p.id}/${q.id}`).toBe(true);
    }
    for (const p of bundled.providers) {
      for (const model of p.models) {
        if (!model.cost) continue;
        expect(model.cost.sources.length, model.id).toBeGreaterThan(0);
        expect(model.cost.verifiedAt <= bundled.verifiedAt, model.id).toBe(true);
      }
    }
  });

  it("uses unique quota ids per provider", () => {
    for (const p of bundled.providers) {
      const ids = p.quotas.map((q) => q.id);
      expect(new Set(ids).size, p.id).toBe(ids.length);
    }
  });

  it("only names models the provider lists", () => {
    for (const { provider: p, quota: q } of allQuotas) {
      for (const model of q.models ?? []) expect(p.models.map((m) => m.id), `${p.id}/${q.id}`).toContain(model);
    }
  });

  it("translates every condition into Spanish", () => {
    for (const { provider: p, quota: q } of allQuotas) {
      if (!q.condition) continue;
      expect(q.condition.es, `${p.id}/${q.id}`).not.toBe(q.condition.en);
    }
  });

  it("records no number for providers that publish none (unknown, never guessed)", () => {
    for (const id of ["gemini", "nvidia", "zai", "ollama"]) expect(provider(bundled, id).quotas, id).toEqual([]);
  });

  it("Groq: every quota names the catalog's models and cites the archived official page it was read from", () => {
    const groq = provider(bundled, "groq");
    for (const q of groq.quotas) {
      expect(q.models?.slice().sort(), q.id).toEqual(groq.models.map((m) => m.id).sort());
      expect(q.sources.some((url) => url.startsWith("https://web.archive.org/")), q.id).toBe(true);
    }
    expect(groq.limits.en).not.toMatch(/no numbers/i);
  });
});

describe("bundled quota data, every field (review: a changed number must fail a test)", () => {
  /** `conditioned`: the quota carries a condition, so §8.4 rule 1 never draws it as a fraction X/Y. */
  type Fields = Pick<Quota, "unit" | "limit" | "window" | "reset" | "scope" | "counter" | "keyState" | "basis" | "confidence" | "verifiedAt"> & {
    readonly conditioned: boolean;
  };
  const utcDay = { kind: "calendar", timeZone: "UTC" } as const;
  const rolling = { kind: "rolling" } as const;
  const unspecified = { kind: "unspecified" } as const;
  const docs = { keyState: "any", basis: "official-docs", verifiedAt: "2026-12-04", conditioned: false } as const;
  const asText = { conditioned: true } as const;
  const groq = { scope: "organization", counter: "each-model", reset: rolling, confidence: "medium", ...docs } as const;

  const expected: Readonly<Record<string, Readonly<Record<string, Fields>>>> = {
    kilo: {
      "free-per-hour": { unit: "requests", limit: 200, window: "hour", reset: unspecified, scope: "ip", counter: "shared", confidence: "high", ...docs, keyState: "without-key" },
    },
    openrouter: {
      "free-per-minute": { unit: "requests", limit: 20, window: "minute", reset: unspecified, scope: "account", counter: "shared", confidence: "medium", ...docs },
      "free-per-day": { unit: "requests", limit: 50, window: "day", reset: utcDay, scope: "account", counter: "shared", confidence: "high", ...docs, ...asText },
      "free-per-day-with-credits": { unit: "requests", limit: 1000, window: "day", reset: utcDay, scope: "account", counter: "shared", confidence: "high", ...docs, ...asText },
    },
    groq: {
      "requests-per-minute": { unit: "requests", limit: 30, window: "minute", ...groq },
      "requests-per-day": { unit: "requests", limit: 1000, window: "day", ...groq },
      "tokens-per-minute": { unit: "tokens", limit: 8000, window: "minute", ...groq },
      "tokens-per-day": { unit: "tokens", limit: 200000, window: "day", ...groq },
    },
    cloudflare: {
      "neurons-per-day": { unit: "neurons", limit: 10000, window: "day", reset: utcDay, scope: "account", counter: "shared", confidence: "high", ...docs },
      "requests-per-minute": { unit: "requests", limit: 300, window: "minute", reset: unspecified, scope: "account", counter: "shared", confidence: "medium", ...docs },
    },
    cohere: {
      "trial-per-month": { unit: "calls", limit: 1000, window: "month", reset: unspecified, scope: "account", counter: "shared", confidence: "medium", ...docs, ...asText },
      "requests-per-minute": { unit: "requests", limit: 20, window: "minute", reset: unspecified, scope: "account", counter: "each-model", confidence: "medium", ...docs, ...asText },
    },
    requesty: {
      "free-per-day": { unit: "requests", limit: 200, window: "day", reset: unspecified, scope: "organization", counter: "shared", confidence: "high", ...docs, ...asText },
      "free-per-minute": { unit: "requests", limit: 20, window: "minute", reset: unspecified, scope: "organization", counter: "shared", confidence: "high", ...docs, ...asText },
    },
  };

  function fields(q: Quota): Fields {
    const { unit, limit, window, reset, scope, counter, keyState, basis, confidence, verifiedAt } = q;
    return { unit, limit, window, reset, scope, counter, keyState, basis, confidence, verifiedAt, conditioned: q.condition !== undefined };
  }

  it("lists exactly these quotas, provider by provider", () => {
    const withQuotas = bundled.providers.filter((p) => p.quotas.length > 0).map((p) => p.id).sort();
    expect(withQuotas).toEqual(Object.keys(expected).sort());
    for (const [providerId, quotas] of Object.entries(expected)) {
      expect(provider(bundled, providerId).quotas.map((q) => q.id).sort(), providerId).toEqual(Object.keys(quotas).sort());
    }
  });

  it.each(Object.entries(expected).flatMap(([p, quotas]) => Object.entries(quotas).map(([q, want]) => [p, q, want] as const)))(
    "%s/%s has exactly the published unit, limit, window, reset, scope, counter, key state, basis, confidence, date and condition",
    (providerId, quotaId, want) => {
      expect(fields(quota(providerId, quotaId))).toEqual(want);
    },
  );

  it.each([
    ["@cf/zai-org/glm-4.7-flash", 5500, 36400],
    ["@cf/openai/gpt-oss-120b", 31818, 68182],
    ["@cf/qwen/qwen3.8-27b", 40909, 290909],
    ["@cf/google/gemma-4-26b-a4b-it", 9091, 27273],
    ["@cf/openai/gpt-oss-20b", 18182, 27273],
  ] as const)("Cloudflare %s costs %i neurons per million input and %i per million output", (id, input, output) => {
    const cost = provider(bundled, "cloudflare").models.find((m) => m.id === id)?.cost;
    expect(cost).toMatchObject({ unit: "neurons", perMillionInput: input, perMillionOutput: output });
    expect(cost?.perMillionCachedInput).toBeUndefined();
  });

  it("gives a cost only to Cloudflare models (the only neuron budget)", () => {
    for (const p of bundled.providers) {
      if (p.id === "cloudflare") continue;
      expect(p.models.filter((m) => m.cost !== undefined).map((m) => m.id), p.id).toEqual([]);
    }
    expect(provider(bundled, "cloudflare").models).toHaveLength(5);
  });

  it.each([
    ["gemini", { errorBody: "google-rpc" }],
    ["nvidia", {}],
    ["groq", { headers: "groq-ratelimit" }],
    ["kilo", {}],
    ["openrouter", { headers: "openrouter-429", keyInfo: "openrouter-key" }],
    ["cloudflare", { errorBody: "cloudflare-code" }],
    ["zai", { errorBody: "zai-code" }],
    ["cohere", {}],
    ["requesty", {}],
    ["ollama", {}],
  ] as const)("%s pins liveUsage %j", (id, liveUsage) => {
    expect(provider(bundled, id).liveUsage).toEqual(liveUsage);
  });

  it("checks liveUsage for every bundled provider", () => {
    expect(bundled.providers.map((p) => p.id).sort()).toEqual(
      ["anthropic", "cloudflare", "cohere", "deepseek", "gemini", "groq", "kilo", "mistral", "nvidia", "ollama", "openai", "openrouter", "requesty", "xai", "zai"],
    );
  });

  it("Groq: the limits text names the models its numbers cover, in both languages", () => {
    const { limits } = provider(bundled, "groq");
    for (const text of [limits.en, limits.es]) {
      for (const name of ["gpt-oss-120b", "gpt-oss-20b", "Qwen3.8 27B"]) expect(text).toContain(name);
    }
  });

  it("Groq: the provider keeps its 2026-12-03 date and low confidence (privacy and phone were not re-read)", () => {
    expect(provider(bundled, "groq")).toMatchObject({ verifiedAt: "2026-12-03", confidence: "low" });
  });

  it("Cohere: both quotas are for trial keys, so a production key never sees X/1000 or X/20", () => {
    for (const q of provider(bundled, "cohere").quotas) {
      expect(q.condition?.en, q.id).toMatch(/^Trial keys/);
      expect(q.condition?.es, q.id).toMatch(/^Claves de prueba/);
    }
    expect(quota("cohere", "trial-per-month").condition?.en).toContain("production keys on newer chat models");
    expect(quota("cohere", "requests-per-minute").condition?.en).toContain("500 per minute on North Mini Code");
  });

  it.each([
    ["free-per-day", "less than 10", "menos de 10"],
    ["free-per-day-with-credits", "at least 10", "al menos 10"],
  ] as const)("OpenRouter %s: credits purchased (all time) %s, as the official table says", (id, en, es) => {
    const condition = quota("openrouter", id).condition;
    expect(condition?.en).toContain(`Credits purchased (all time): ${en}`);
    expect(condition?.en).toContain("currently 9 credits");
    expect(condition?.es).toContain(`Créditos comprados (en total): ${es}`);
    expect(condition?.es).toContain("ahora 9 créditos");
  });
});
