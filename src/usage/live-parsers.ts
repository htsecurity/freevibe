import { parseDuration } from "../gateway/retry.js";
import type { QuotaUnit, UsageEvent } from "./types.js";

/**
 * Live usage readings a provider publishes itself (spec §8.1 `liveUsage`, §8.2 `live` events).
 * Parsers are strict: any value that is not a plain non-negative integer (or, for resets, a valid
 * duration or epoch) is ignored, and an inconsistent pair (remaining above limit) yields nothing.
 * A number the provider did not send is never filled in (§8.4 rule 4).
 */

/** One reading, before it is written as a `live` event. */
export interface LiveReading {
  readonly unit: QuotaUnit;
  readonly window: "minute" | "day";
  readonly limit?: number;
  readonly remaining?: number;
  readonly resetsAt?: number;
}

export type HeaderParser = "groq-ratelimit" | "openrouter-429";
type HeaderSource = Pick<Headers, "get">;

/** Parsers whose readings come from response headers or a key endpoint, versus an error body (§8.4 rules 1, 5, 9). */
const HEADER_PARSERS: ReadonlySet<string> = new Set(["groq-ratelimit", "openrouter-429", "openrouter-key"]);

export function isHeaderParser(parser: string): boolean {
  return HEADER_PARSERS.has(parser);
}

/** Below this, an OpenRouter reset is the per-minute limit; above it, the daily free-model limit. */
const OPENROUTER_DAILY_THRESHOLD_MS = 5 * 60 * 1000;
const EPOCH_MS_THRESHOLD = 1e12;

function integerHeader(headers: HeaderSource, name: string): number | undefined {
  const value = headers.get(name)?.trim();
  if (!value || !/^\d{1,15}$/.test(value)) return undefined;
  return Number(value);
}

function reading(base: { unit: QuotaUnit; window: "minute" | "day" }, limit?: number, remaining?: number, resetsAt?: number): LiveReading | undefined {
  if (limit === undefined && remaining === undefined) return undefined;
  if (limit !== undefined && remaining !== undefined && remaining > limit) return undefined;
  return {
    ...base,
    ...(limit !== undefined ? { limit } : {}),
    ...(remaining !== undefined ? { remaining } : {}),
    ...(resetsAt !== undefined ? { resetsAt } : {}),
  };
}

function durationReset(headers: HeaderSource, name: string, now: number): number | undefined {
  const raw = headers.get(name);
  if (!raw) return undefined;
  const ms = parseDuration(raw);
  return ms === undefined ? undefined : now + Math.ceil(ms);
}

/**
 * Groq (documented at console.groq.com/docs/rate-limits; not captured live here): `-requests`
 * headers are requests per day, `-tokens` headers are tokens per minute, and resets are durations
 * such as `2m59.56s`.
 */
export function parseGroqRateLimit(headers: HeaderSource, now: number): LiveReading[] {
  const requests = reading(
    { unit: "requests", window: "day" },
    integerHeader(headers, "x-ratelimit-limit-requests"),
    integerHeader(headers, "x-ratelimit-remaining-requests"),
    durationReset(headers, "x-ratelimit-reset-requests", now),
  );
  const tokens = reading(
    { unit: "tokens", window: "minute" },
    integerHeader(headers, "x-ratelimit-limit-tokens"),
    integerHeader(headers, "x-ratelimit-remaining-tokens"),
    durationReset(headers, "x-ratelimit-reset-tokens", now),
  );
  return [requests, tokens].filter((item): item is LiveReading => item !== undefined);
}

/**
 * OpenRouter sends `X-RateLimit-Limit/Remaining/Reset` (reset in epoch ms) on a 429. The window is
 * not named, so it is taken from the reset: more than 5 minutes away means the daily limit.
 * Without a reset the window is unknown and nothing is recorded.
 */
export function parseOpenRouter429(headers: HeaderSource, now: number, status: number): LiveReading[] {
  if (status !== 429) return [];
  const rawReset = integerHeader(headers, "x-ratelimit-reset");
  if (rawReset === undefined) return [];
  const resetsAt = rawReset >= EPOCH_MS_THRESHOLD ? rawReset : rawReset * 1000;
  if (resetsAt <= now) return [];
  const window = resetsAt - now > OPENROUTER_DAILY_THRESHOLD_MS ? "day" : "minute";
  const result = reading(
    { unit: "requests", window },
    integerHeader(headers, "x-ratelimit-limit"),
    integerHeader(headers, "x-ratelimit-remaining"),
    resetsAt,
  );
  return result ? [result] : [];
}

/** Runs the parser the bundled catalog names for a provider (`liveUsage.headers`). */
export function parseLiveHeaders(parser: HeaderParser, headers: HeaderSource, now: number, status: number): LiveReading[] {
  if (parser === "groq-ratelimit") return parseGroqRateLimit(headers, now);
  return parseOpenRouter429(headers, now, status);
}

/** The `live` event for a reading. `model` is the target model when the reading is per model. */
export function liveEvent(provider: string, model: string | undefined, parser: string, item: LiveReading, now: number): UsageEvent {
  return {
    v: 1,
    k: "live",
    t: now,
    p: provider,
    ...(model !== undefined ? { m: model } : {}),
    parser,
    unit: item.unit,
    window: item.window,
    ...(item.limit !== undefined ? { limit: item.limit } : {}),
    ...(item.remaining !== undefined ? { remaining: item.remaining } : {}),
    ...(item.resetsAt !== undefined ? { resetsAt: item.resetsAt } : {}),
  };
}
