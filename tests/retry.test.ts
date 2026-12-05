import { describe, expect, it } from "vitest";
import {
  classifyStatus,
  cooldownFor,
  DAILY_QUOTA_COOLDOWN,
  DEFAULT_COOLDOWN,
  parseDuration,
  parseRetryAfterMs,
} from "../src/gateway/retry.js";

const NOW = Date.parse("2026-12-03T12:00:00Z");
const headers = (entries: Record<string, string>): Headers => new Headers(entries);

describe("classifyStatus", () => {
  it("maps provider status codes to fallback behaviour", () => {
    expect(classifyStatus(429)).toBe("rate_limited");
    expect(classifyStatus(402)).toBe("rate_limited");
    expect(classifyStatus(401)).toBe("auth");
    expect(classifyStatus(403)).toBe("auth");
    expect(classifyStatus(404)).toBe("not_found");
    expect(classifyStatus(400)).toBe("bad_request");
    expect(classifyStatus(413)).toBe("bad_request");
    expect(classifyStatus(500)).toBe("upstream");
    expect(classifyStatus(503)).toBe("upstream");
  });
});

describe("parseDuration", () => {
  it("parses Go-style durations from x-ratelimit-reset headers", () => {
    expect(parseDuration("2m59.56s")).toBeCloseTo(179_560);
    expect(parseDuration("7.66s")).toBeCloseTo(7_660);
    expect(parseDuration("1h2m")).toBe(3_720_000);
    expect(parseDuration("250ms")).toBe(250);
    expect(parseDuration("12")).toBe(12_000);
  });

  it("rejects text that is not a duration", () => {
    expect(parseDuration("soon")).toBeUndefined();
    expect(parseDuration("5 minutes")).toBeUndefined();
  });
});

describe("parseRetryAfterMs", () => {
  it("reads Retry-After in seconds", () => {
    expect(parseRetryAfterMs(headers({ "retry-after": "17" }), "", NOW)).toBe(17_000);
  });

  it("reads Retry-After as an HTTP date", () => {
    const date = new Date(NOW + 90_000).toUTCString();
    expect(parseRetryAfterMs(headers({ "retry-after": date }), "", NOW)).toBe(90_000);
  });

  it("reads Groq-style x-ratelimit-reset-requests", () => {
    expect(parseRetryAfterMs(headers({ "x-ratelimit-reset-requests": "1m30s" }), "", NOW)).toBe(90_000);
  });

  it("reads an epoch X-RateLimit-Reset in ms or seconds", () => {
    expect(parseRetryAfterMs(headers({ "x-ratelimit-reset": String(NOW + 5_000) }), "", NOW)).toBe(5_000);
    expect(parseRetryAfterMs(headers({ "x-ratelimit-reset": String(Math.floor(NOW / 1000) + 60) }), "", NOW)).toBe(60_000);
  });

  it("reads a Google retryDelay from the error body", () => {
    const body = JSON.stringify([{ error: { details: [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "34s" }] } }]);
    expect(parseRetryAfterMs(headers({}), body, NOW)).toBe(34_000);
  });

  it("returns undefined without any hint", () => {
    expect(parseRetryAfterMs(headers({}), "{}", NOW)).toBeUndefined();
  });
});

describe("cooldownFor", () => {
  it("uses the server hint for rate limits", () => {
    expect(cooldownFor("rate_limited", headers({ "retry-after": "5" }), "", NOW)).toBe(5_000);
  });

  it("benches longer when a daily quota is exhausted and no reset is given", () => {
    expect(cooldownFor("rate_limited", headers({}), "Rate limit exceeded: free-models-per-day", NOW)).toBe(DAILY_QUOTA_COOLDOWN);
  });

  it("treats Gemini per-day quota ids as daily even with a short retryDelay", () => {
    const daily = JSON.stringify({ error: { details: [{ quotaId: "GenerateRequestsPerDayPerProjectPerModel-FreeTier" }, { retryDelay: "20s" }] } });
    expect(cooldownFor("rate_limited", headers({}), daily, NOW)).toBe(DAILY_QUOTA_COOLDOWN);
    const perMinute = JSON.stringify({ error: { message: "You exceeded your current quota", details: [{ quotaId: "GenerateRequestsPerMinutePerProjectPerModel-FreeTier" }, { retryDelay: "20s" }] } });
    expect(cooldownFor("rate_limited", headers({}), perMinute, NOW)).toBe(20_000);
  });

  it("uses defaults for other failures and none for bad requests", () => {
    expect(cooldownFor("rate_limited", headers({}), "slow down", NOW)).toBe(DEFAULT_COOLDOWN.rate_limited);
    expect(cooldownFor("auth", undefined, "", NOW)).toBe(DEFAULT_COOLDOWN.auth);
    expect(cooldownFor("bad_request", undefined, "", NOW)).toBe(0);
  });

  it("never benches for more than a day", () => {
    expect(cooldownFor("rate_limited", headers({ "retry-after": "999999" }), "", NOW)).toBe(24 * 60 * 60 * 1000);
  });
});
