import { describe, expect, it, vi } from "vitest";
import { isHeaderParser, liveEvent, parseGroqRateLimit, parseLiveHeaders, parseOpenRouter429 } from "../src/usage/live-parsers.js";
import { KEY_POLL_INTERVAL_MS, KEY_POLL_MIN_GAP_MS, OPENROUTER_KEY_URL, OpenRouterKeyPoller, keyInfoReading, parseKeyInfo } from "../src/usage/openrouter-key.js";
import { parseEventLine, serializeEvent } from "../src/usage/event-log.js";

const NOW = Date.UTC(2026, 11, 4, 10, 40);

describe("groq-ratelimit headers", () => {
  it("reads requests per day and tokens per minute with duration resets", () => {
    const headers = new Headers({
      "x-ratelimit-limit-requests": "1000",
      "x-ratelimit-remaining-requests": "588",
      "x-ratelimit-reset-requests": "2h59m0s",
      "x-ratelimit-limit-tokens": "8000",
      "x-ratelimit-remaining-tokens": "7500",
      "x-ratelimit-reset-tokens": "7.66s",
    });
    expect(parseGroqRateLimit(headers, NOW)).toEqual([
      { unit: "requests", window: "day", limit: 1000, remaining: 588, resetsAt: NOW + (2 * 60 + 59) * 60 * 1000 },
      { unit: "tokens", window: "minute", limit: 8000, remaining: 7500, resetsAt: NOW + 7660 },
    ]);
  });

  it("ignores missing, malformed and inconsistent values instead of guessing", () => {
    expect(parseGroqRateLimit(new Headers(), NOW)).toEqual([]);
    expect(parseGroqRateLimit(new Headers({ "x-ratelimit-limit-requests": "lots", "x-ratelimit-remaining-requests": "-1" }), NOW)).toEqual([]);
    expect(parseGroqRateLimit(new Headers({ "x-ratelimit-limit-requests": "10", "x-ratelimit-remaining-requests": "11" }), NOW)).toEqual([]);
    expect(parseGroqRateLimit(new Headers({ "x-ratelimit-remaining-requests": "5", "x-ratelimit-reset-requests": "soon" }), NOW)).toEqual([
      { unit: "requests", window: "day", remaining: 5 },
    ]);
  });
});

describe("openrouter-429 headers", () => {
  it("reads a daily limit from a 429 whose reset is hours away (epoch ms)", () => {
    const reset = Date.UTC(2026, 11, 5);
    const headers = new Headers({ "x-ratelimit-limit": "50", "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(reset) });
    expect(parseOpenRouter429(headers, NOW, 429)).toEqual([{ unit: "requests", window: "day", limit: 50, remaining: 0, resetsAt: reset }]);
    expect(parseLiveHeaders("openrouter-429", headers, NOW, 429)).toHaveLength(1);
  });

  it("a reset within 5 minutes is the per-minute limit; epoch seconds are accepted", () => {
    const resetSeconds = Math.floor((NOW + 30_000) / 1000);
    const headers = new Headers({ "x-ratelimit-limit": "20", "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(resetSeconds) });
    expect(parseOpenRouter429(headers, NOW, 429)).toEqual([{ unit: "requests", window: "minute", limit: 20, remaining: 0, resetsAt: resetSeconds * 1000 }]);
  });

  it("records nothing on a 200, without a reset, or with a reset in the past", () => {
    const headers = new Headers({ "x-ratelimit-limit": "50", "x-ratelimit-remaining": "3", "x-ratelimit-reset": String(NOW + 3_600_000) });
    expect(parseOpenRouter429(headers, NOW, 200)).toEqual([]);
    expect(parseOpenRouter429(new Headers({ "x-ratelimit-limit": "50" }), NOW, 429)).toEqual([]);
    expect(parseOpenRouter429(new Headers({ "x-ratelimit-limit": "50", "x-ratelimit-reset": String(NOW - 1) }), NOW, 429)).toEqual([]);
  });
});

describe("live events", () => {
  it("become valid log lines", () => {
    const event = liveEvent("groq", "m", "groq-ratelimit", { unit: "requests", window: "day", limit: 1000, remaining: 1 }, NOW);
    expect(parseEventLine((serializeEvent(event) ?? "").trimEnd())).toEqual(event);
    expect(isHeaderParser("groq-ratelimit")).toBe(true);
    expect(isHeaderParser("openrouter-key")).toBe(true);
    expect(isHeaderParser("google-rpc")).toBe(false);
  });
});

describe("OpenRouter /api/v1/key", () => {
  const KEY = "sk-or-v1-secret-test-value";

  it("keeps only is_free_tier and free_model_daily_requests", () => {
    expect(parseKeyInfo({ data: { is_free_tier: true, free_model_daily_requests: 50, label: "x", usage: 3, limit: 9 } })).toEqual({ isFreeTier: true, freeModelDailyRequests: 50 });
    expect(parseKeyInfo({ data: {} })).toBeUndefined();
    expect(parseKeyInfo({ data: { free_model_daily_requests: "50" } })).toBeUndefined();
    expect(parseKeyInfo("nope")).toBeUndefined();
    expect(keyInfoReading({ freeModelDailyRequests: 1000 })).toEqual({ unit: "requests", window: "day", limit: 1000 });
    expect(keyInfoReading({ isFreeTier: true })).toBeUndefined();
  });

  function poller(answer: () => Promise<Response>, key: string | null = KEY) {
    let now = NOW;
    const fetchImpl = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(() => answer());
    const onInfo = vi.fn();
    const instance = new OpenRouterKeyPoller({ fetchImpl, getKey: () => key ?? undefined, clock: () => now, onInfo });
    return { instance, fetchImpl, onInfo, advance: (ms: number) => (now += ms) };
  }

  it("never calls without a key", async () => {
    const { instance, fetchImpl } = poller(async () => Response.json({ data: { free_model_daily_requests: 50 } }), null);
    expect(await instance.poll("start")).toBeUndefined();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("calls only the fixed URL, with the key in the authorization header and redirects refused", async () => {
    const { instance, fetchImpl, onInfo } = poller(async () => Response.json({ data: { is_free_tier: true, free_model_daily_requests: 50 } }));
    expect(await instance.poll("start")).toEqual({ isFreeTier: true, freeModelDailyRequests: 50 });
    const [url, init] = fetchImpl.mock.calls[0] ?? [];
    expect(url).toBe(OPENROUTER_KEY_URL);
    expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${KEY}`);
    expect(init?.redirect).toBe("error");
    expect(onInfo).toHaveBeenCalledWith({ isFreeTier: true, freeModelDailyRequests: 50 }, NOW);
  });

  it("polls while in use at most every 5 minutes; start, /uso and a 429 may poll sooner but not in a burst", async () => {
    const { instance, fetchImpl, advance } = poller(async () => Response.json({ data: { free_model_daily_requests: 50 } }));
    await instance.poll("start");
    await instance.poll("rate-limited");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    advance(KEY_POLL_MIN_GAP_MS);
    await instance.poll("in-use");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    await instance.poll("usage-panel");
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    advance(KEY_POLL_INTERVAL_MS);
    await instance.poll("in-use");
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it("swallows errors and never puts the key in a result", async () => {
    const failing = poller(async () => {
      throw new Error(`network down for ${KEY}`);
    });
    await expect(failing.instance.poll("start")).resolves.toBeUndefined();
    const denied = poller(async () => Response.json({ error: { message: `bad key ${KEY}` } }, { status: 401 }));
    expect(await denied.instance.poll("start")).toBeUndefined();
    expect(denied.onInfo).not.toHaveBeenCalled();
    const weird = poller(async () => Response.json({ data: { free_model_daily_requests: 50, key: KEY } }));
    expect(JSON.stringify(await weird.instance.poll("start"))).not.toContain(KEY);
  });
});
