/** How an upstream failure is handled: whether to fall back and how long to bench the target. */
export type FailureKind =
  | "rate_limited"
  | "auth"
  | "not_found"
  | "bad_request"
  | "upstream"
  | "network"
  | "timeout"
  | "empty";

export const SECOND = 1_000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;

const MIN_COOLDOWN = SECOND;
const MAX_COOLDOWN = 24 * HOUR;

export const DEFAULT_COOLDOWN: Readonly<Record<FailureKind, number>> = {
  rate_limited: MINUTE,
  auth: 15 * MINUTE,
  not_found: HOUR,
  bad_request: 0,
  upstream: 20 * SECOND,
  network: 20 * SECOND,
  timeout: 30 * SECOND,
  empty: 20 * SECOND,
};

/** Without a reset hint, a daily quota message benches the target for this long. */
export const DAILY_QUOTA_COOLDOWN = 30 * MINUTE;

export function classifyStatus(status: number): FailureKind {
  if (status === 429) return "rate_limited";
  if (status === 401 || status === 403) return "auth";
  if (status === 404) return "not_found";
  if (status === 402) return "rate_limited"; // "payment required": free credits exhausted
  if (status === 400 || status === 413 || status === 422) return "bad_request";
  return "upstream";
}

export function clampCooldown(ms: number): number {
  if (!Number.isFinite(ms) || ms <= 0) return 0;
  return Math.min(Math.max(ms, MIN_COOLDOWN), MAX_COOLDOWN);
}

/** Parses Go-style durations used by some providers: "2m59.56s", "7.66s", "1h2m", "250ms". */
export function parseDuration(text: string): number | undefined {
  const trimmed = text.trim();
  if (/^\d+(\.\d+)?$/.test(trimmed)) return Number(trimmed) * SECOND;
  const pattern = /(\d+(?:\.\d+)?)(ms|h|m|s)/g;
  let total = 0;
  let consumed = "";
  for (const match of trimmed.matchAll(pattern)) {
    const value = Number(match[1]);
    const unit = match[2];
    consumed += match[0];
    if (unit === "ms") total += value;
    else if (unit === "s") total += value * SECOND;
    else if (unit === "m") total += value * MINUTE;
    else if (unit === "h") total += value * HOUR;
  }
  return consumed.length > 0 && consumed === trimmed.replace(/\s+/g, "") ? total : undefined;
}

type HeaderSource = Pick<Headers, "get">;

/**
 * Works out how long to wait before retrying a rate-limited target, from (in order):
 * Retry-After (seconds or HTTP date), x-ratelimit-reset-requests (duration),
 * X-RateLimit-Reset (epoch seconds or ms) and a Google-style "retryDelay": "34s" in the body.
 */
export function parseRetryAfterMs(headers: HeaderSource, body: string, now: number): number | undefined {
  const retryAfter = headers.get("retry-after");
  if (retryAfter) {
    const trimmed = retryAfter.trim();
    if (/^\d+(\.\d+)?$/.test(trimmed)) return Number(trimmed) * SECOND;
    const date = Date.parse(trimmed);
    if (!Number.isNaN(date)) return Math.max(date - now, 0);
  }
  const resetRequests = headers.get("x-ratelimit-reset-requests");
  if (resetRequests) {
    const duration = parseDuration(resetRequests);
    if (duration !== undefined) return duration;
  }
  const reset = headers.get("x-ratelimit-reset");
  if (reset && /^\d+$/.test(reset.trim())) {
    const value = Number(reset.trim());
    const epochMs = value > 1e12 ? value : value * SECOND;
    if (epochMs > now) return epochMs - now;
  }
  const retryDelay = /"retryDelay"\s*:\s*"([\d.]+)s"/.exec(body);
  if (retryDelay?.[1]) return Number(retryDelay[1]) * SECOND;
  return undefined;
}

/**
 * True when a 429 is about a daily cap (e.g. Gemini's "...PerDayPerProject..." quota id or
 * OpenRouter's "free-models-per-day"). Generic "exceeded your current quota" text is NOT
 * enough: Gemini uses it for per-minute limits too.
 */
export function looksLikeDailyQuota(body: string): boolean {
  return /per[\s_-]?day|daily|\bRPD\b|free-models-per-day/i.test(body);
}

/** Cooldown for a failure, honouring server hints for rate limits. */
export function cooldownFor(kind: FailureKind, headers: HeaderSource | undefined, body: string, now: number): number {
  if (kind === "rate_limited") {
    const hinted = headers ? parseRetryAfterMs(headers, body, now) : undefined;
    // A daily cap is not lifted by a short per-request retry hint: re-probe it sparingly.
    if (looksLikeDailyQuota(body)) return clampCooldown(Math.max(hinted ?? 0, DAILY_QUOTA_COOLDOWN));
    if (hinted !== undefined) return clampCooldown(hinted);
    return DEFAULT_COOLDOWN.rate_limited;
  }
  return clampCooldown(DEFAULT_COOLDOWN[kind]);
}
