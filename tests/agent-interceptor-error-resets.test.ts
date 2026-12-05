import { beforeAll, describe, expect, it } from "vitest";
import { bundledCatalogDir, loadCatalogFrom } from "../src/catalog/load.js";
import type { Catalog, Provider } from "../src/catalog/schema.js";
import { Cooldowns } from "../src/gateway/cooldown.js";
import { UsageStore } from "../src/gateway/usage.js";
import { MAX_ERROR_BODY_BYTES, bodyReadings, knownReset, sanitizeErrorText, tapError } from "../src/agent/gateway/error-resets.js";

/**
 * Spec §2.2 job 5: known resets per parser, with fixed clocks. No real capture of these error bodies
 * exists (A3: no live calls), so the bodies below are written from the providers' documented shapes;
 * every parser fails closed (no bench) on anything it does not recognise.
 */

// Friday 4 Dec 2026 10:40 UTC = 02:40 in Los Angeles (PST, UTC-8).
const NOW = Date.UTC(2026, 11, 4, 10, 40);
const HOUR = 3_600_000;
const NEXT_UTC_MIDNIGHT = Date.UTC(2026, 11, 5);
const NEXT_PACIFIC_MIDNIGHT = Date.UTC(2026, 11, 5, 8);
const none = new Headers();

function input(status: number, body: unknown, headers: Headers = none): { status: number; headers: Headers; body: string; now: number } {
  return { status, headers, body: typeof body === "string" ? body : JSON.stringify(body), now: NOW };
}

const geminiDaily = [
  {
    error: {
      code: 429,
      message: "You exceeded your current quota.",
      status: "RESOURCE_EXHAUSTED",
      details: [
        {
          "@type": "type.googleapis.com/google.rpc.QuotaFailure",
          violations: [
            {
              quotaMetric: "generativelanguage.googleapis.com/generate_content_free_tier_requests",
              quotaId: "GenerateRequestsPerDayPerProjectPerModel-FreeTier",
              quotaValue: "250",
            },
          ],
        },
        { "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "34s" },
      ],
    },
  },
];

describe("cloudflare-code", () => {
  it("3036 (daily neurons used up) resets at the next 00:00 UTC", () => {
    expect(knownReset("cloudflare-code", input(429, { success: false, errors: [{ code: 3036, message: "daily free allocation used" }] }))).toBe(NEXT_UTC_MIDNIGHT);
    expect(knownReset("cloudflare-code", input(400, { error: { code: 3036, message: "x" } }))).toBe(NEXT_UTC_MIDNIGHT);
  });

  it("other codes, other shapes and non-JSON give no reset", () => {
    expect(knownReset("cloudflare-code", input(429, { errors: [{ code: 3040, message: "capacity" }] }))).toBeUndefined();
    expect(knownReset("cloudflare-code", input(429, "3036"))).toBeUndefined();
    expect(knownReset("cloudflare-code", input(429, { errors: [{ code: "3036" }] }))).toBeUndefined();
  });
});

describe("zai-code", () => {
  const at = NOW + 3 * HOUR;
  it("1308 and 1310 reset at next_flush_time (epoch ms, epoch s, or ISO with an offset)", () => {
    expect(knownReset("zai-code", input(429, { error: { code: "1308", message: "limit", next_flush_time: at } }))).toBe(at);
    expect(knownReset("zai-code", input(429, { error: { code: 1310, message: "limit" }, next_flush_time: at / 1000 }))).toBe(at);
    expect(knownReset("zai-code", input(429, { error: { code: "1308", next_flush_time: new Date(at).toISOString() } }))).toBe(at);
    expect(knownReset("zai-code", input(429, { error: { code: "1308", next_flush_time: "2026-12-04T13:40:00+00:00" } }))).toBe(at);
  });

  it("never guesses a time zone, a past time, a far-future time or another code", () => {
    expect(knownReset("zai-code", input(429, { error: { code: "1308", next_flush_time: "2026-12-04 13:40:00" } }))).toBeUndefined();
    expect(knownReset("zai-code", input(429, { error: { code: "1308", next_flush_time: NOW - 1000 } }))).toBeUndefined();
    expect(knownReset("zai-code", input(429, { error: { code: "1308", next_flush_time: NOW + 400 * 24 * HOUR } }))).toBeUndefined();
    expect(knownReset("zai-code", input(429, { error: { code: "1309", next_flush_time: at } }))).toBeUndefined();
    expect(knownReset("zai-code", input(429, { error: { code: "1308", message: "no time" } }))).toBeUndefined();
  });
});

describe("google-rpc", () => {
  it("a per-day quota resets at the next 00:00 America/Los_Angeles", () => {
    expect(knownReset("google-rpc", input(429, geminiDaily))).toBe(NEXT_PACIFIC_MIDNIGHT);
    expect(knownReset("google-rpc", input(429, geminiDaily[0]))).toBe(NEXT_PACIFIC_MIDNIGHT);
  });

  it("is DST-aware: in July Pacific midnight is 07:00 UTC", () => {
    const july = Date.UTC(2026, 6, 10, 12);
    expect(knownReset("google-rpc", { ...input(429, geminiDaily), now: july })).toBe(Date.UTC(2026, 6, 11, 7));
  });

  it("a per-minute quota is not a known reset", () => {
    const minute = JSON.parse(JSON.stringify(geminiDaily).replace("PerDay", "PerMinute")) as unknown;
    expect(knownReset("google-rpc", input(429, minute))).toBeUndefined();
  });

  it("reads the stated quota value as a body reading («límite visto»), never inventing a limit or a reset", () => {
    expect(bodyReadings("google-rpc", JSON.stringify(geminiDaily))).toEqual([{ unit: "requests", window: "day", limit: 250 }]);
    const tokens = JSON.stringify(geminiDaily)
      .replace("generate_content_free_tier_requests", "generate_content_free_tier_input_token_count")
      .replace("PerDay", "PerMinute")
      .replace("\"250\"", "\"250000\"");
    expect(bodyReadings("google-rpc", tokens)).toEqual([{ unit: "input-tokens", window: "minute", limit: 250000 }]);
    expect(bodyReadings("google-rpc", JSON.stringify(geminiDaily).replace("\"250\"", "\"lots\""))).toEqual([]);
    expect(bodyReadings("cloudflare-code", JSON.stringify(geminiDaily))).toEqual([]);
  });
});

describe("openrouter-429", () => {
  it("a daily 429 resets at X-RateLimit-Reset", () => {
    const reset = Date.UTC(2026, 11, 5);
    const headers = new Headers({ "x-ratelimit-limit": "50", "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(reset) });
    expect(knownReset("openrouter-429", input(429, { error: { message: "Rate limit exceeded" } }, headers))).toBe(reset);
  });

  it("a daily 429 without the header resets at the next 00:00 UTC", () => {
    expect(knownReset("openrouter-429", input(429, { error: { message: "Rate limit exceeded: free-models-per-day" } }))).toBe(NEXT_UTC_MIDNIGHT);
  });

  it("a per-minute 429 or another status is not a known reset", () => {
    const soon = new Headers({ "x-ratelimit-reset": String(NOW + 30_000) });
    expect(knownReset("openrouter-429", input(429, { error: { message: "Rate limit exceeded" } }, soon))).toBeUndefined();
    expect(knownReset("openrouter-429", input(500, { error: { message: "free-models-per-day" } }))).toBeUndefined();
  });
});

describe("groq-ratelimit", () => {
  it("a 429 with no requests left resets at x-ratelimit-reset-requests", () => {
    const headers = new Headers({ "x-ratelimit-remaining-requests": "0", "x-ratelimit-reset-requests": "2h0m0s" });
    expect(knownReset("groq-ratelimit", input(429, "{}", headers))).toBe(NOW + 2 * HOUR);
  });

  it("a 429 for tokens per minute, with requests still left, does not mark the day exhausted", () => {
    const headers = new Headers({ "x-ratelimit-remaining-requests": "412", "x-ratelimit-reset-requests": "2h0m0s", "x-ratelimit-remaining-tokens": "0" });
    expect(knownReset("groq-ratelimit", input(429, "{}", headers))).toBeUndefined();
    expect(knownReset("groq-ratelimit", input(503, "{}", new Headers({ "x-ratelimit-remaining-requests": "0", "x-ratelimit-reset-requests": "1h" })))).toBeUndefined();
  });
});

describe("kilo and unknown parsers", () => {
  it("have no documented body, so they never bench", () => {
    expect(knownReset("kilo", input(429, { error: { message: "Rate limit exceeded, resets tomorrow" } }))).toBeUndefined();
    expect(knownReset("nonsense", input(429, geminiDaily))).toBeUndefined();
  });
});

describe("sanitizeErrorText", () => {
  const key = "sk-live-0123456789abcdef";
  it("redacts keys and strips terminal escapes, inside JSON strings too", () => {
    const raw = JSON.stringify({ error: { message: `bad key ${key} \u001b]0;pwned\u0007\u001b[31mred`, code: 401 } });
    const clean = sanitizeErrorText(raw, [key]);
    expect(clean).not.toContain(key);
    // eslint-disable-next-line no-control-regex
    expect(clean).not.toMatch(/\u001b|\\u001b|\u0007|\\u0007/);
    expect(JSON.parse(clean)).toEqual({ error: { message: "bad key [redacted] red", code: 401 } });
  });

  it("handles text that is not JSON, and a key split by an escape", () => {
    const split = `${key.slice(0, 6)}\u001b[0m${key.slice(6)}`;
    const clean = sanitizeErrorText(`oops ${split}\u009b2J`, [key]);
    expect(clean).toMatch(/^oops \[redacted\]/);
    // eslint-disable-next-line no-control-regex
    expect(clean).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/);
  });
});

describe("tapError", () => {
  let catalog: Catalog;
  const provider = (id: string): Provider => {
    const found = catalog.providers.find((item) => item.id === id);
    if (!found) throw new Error(`no provider ${id}`);
    return found;
  };
  const clock = (): number => NOW;
  const secret = "cf-token-abcdefghijklmnop";

  beforeAll(async () => {
    catalog = await loadCatalogFrom(bundledCatalogDir());
  });

  function deps(): { usage: UsageStore; cooldowns: Cooldowns; clock: () => number; secrets: string[] } {
    return { usage: new UsageStore(undefined, clock), cooldowns: new Cooldowns(clock), clock, secrets: [secret] };
  }

  it("Cloudflare 3036 benches the whole provider until 00:00 UTC and writes an exhausted bench event", async () => {
    const d = deps();
    const body = JSON.stringify({ success: false, errors: [{ code: 3036, message: `used up (token ${secret})` }] });
    const response = new Response(body, { status: 429, statusText: "Too Many Requests", headers: { "content-type": "application/json" } });
    const out = await tapError(response, { provider: provider("cloudflare"), model: "@cf/openai/gpt-oss-120b" }, d);
    expect(out.status).toBe(429);
    expect(out.bodyUsed).toBe(false);
    const text = await out.text();
    expect(text).not.toContain(secret);
    expect(JSON.parse(text)).toMatchObject({ errors: [{ code: 3036 }] });
    expect(d.cooldowns.active()).toEqual([{ key: "p:cloudflare", until: NEXT_UTC_MIDNIGHT, reason: "rate_limited" }]);
    expect(d.usage.events(0)).toEqual([
      { v: 1, k: "bench", t: NOW, p: "cloudflare", until: NEXT_UTC_MIDNIGHT, reason: "rate_limited", exhausted: true, resetsAt: NEXT_UTC_MIDNIGHT },
    ]);
  });

  it("a per-model provider benches the model and records the stated limit as a body reading", async () => {
    const d = deps();
    const response = new Response(JSON.stringify(geminiDaily), { status: 429 });
    await tapError(response, { provider: provider("gemini"), model: "gemini-flash" }, d);
    expect(d.cooldowns.active()).toEqual([{ key: "m:gemini/gemini-flash", until: NEXT_PACIFIC_MIDNIGHT, reason: "rate_limited" }]);
    expect(d.usage.events(0)).toEqual([
      { v: 1, k: "live", t: NOW, p: "gemini", m: "gemini-flash", parser: "google-rpc", unit: "requests", window: "day", limit: 250 },
      { v: 1, k: "bench", t: NOW, p: "gemini", m: "gemini-flash", until: NEXT_PACIFIC_MIDNIGHT, reason: "rate_limited", exhausted: true, resetsAt: NEXT_PACIFIC_MIDNIGHT },
    ]);
  });

  it("a longer bench is kept when the router benches the same key for less afterwards", async () => {
    const d = deps();
    await tapError(new Response(JSON.stringify(geminiDaily), { status: 429 }), { provider: provider("gemini"), model: "g" }, d);
    d.cooldowns.bench("m:gemini/g", 60_000, "rate_limited");
    expect(d.cooldowns.remaining("gemini", "g")).toBe(NEXT_PACIFIC_MIDNIGHT - NOW);
  });

  it("an unknown error benches nothing and records nothing", async () => {
    const d = deps();
    const out = await tapError(new Response("upstream exploded", { status: 500 }), { provider: provider("kilo"), model: "kilo-auto/free" }, d);
    expect(await out.text()).toBe("upstream exploded");
    expect(d.cooldowns.active()).toEqual([]);
    expect(d.usage.events(0)).toEqual([]);
  });

  it("reads at most 64 KB of the body", async () => {
    const d = deps();
    const out = await tapError(new Response("x".repeat(MAX_ERROR_BODY_BYTES * 3), { status: 502 }), { provider: provider("kilo"), model: "m" }, d);
    expect((await out.text()).length).toBe(MAX_ERROR_BODY_BYTES);
  });

  it("works before attach: no usage store or cooldowns, still sanitizes", async () => {
    const out = await tapError(new Response(`key ${secret}`, { status: 401 }), { provider: provider("zai"), model: "glm" }, { clock, secrets: [secret] });
    expect(await out.text()).toBe("key [redacted]");
  });
});
