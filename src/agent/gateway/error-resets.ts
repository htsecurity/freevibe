import { z } from "zod";
import { modelKey, providerKey, type Cooldowns } from "../../gateway/cooldown.js";
import { looksLikeDailyQuota, parseDuration } from "../../gateway/retry.js";
import { redactSecrets } from "../../lib/keys.js";
import { stripTerminal } from "../../lib/sanitize.js";
import type { LiveReading } from "../../usage/live-parsers.js";
import { nextDayStart } from "../../usage/reset-time.js";
import { copyHeaders, scopedModel, type TapDeps, type TapTarget } from "./tap.js";

/**
 * The error tap (spec §2.2 job 5). On a non-2xx it reads at most 64 KB of the body and, with the
 * parsers the bundled catalog names for the provider (`liveUsage.errorBody` and `.headers`), finds a
 * reset the provider stated or documented. With one it benches the target until then and writes a
 * `bench` event with `exhausted: true`. Anything it does not recognise benches nothing (the router's
 * own short bench still applies). The router then gets the body redacted and stripped of terminal
 * escapes, so a key or an escape sequence in a provider error never reaches the agent or the screen.
 *
 * No real capture of these error bodies exists (A3: no live calls); the shapes follow the providers'
 * documentation and every parser fails closed.
 */

export const MAX_ERROR_BODY_BYTES = 64 * 1024;
/** A stated reset further away than this is not believed (monthly quotas are the longest). */
const MAX_RESET_AHEAD_MS = 32 * 24 * 60 * 60 * 1000;
const EPOCH_MS_THRESHOLD = 1e12;
const OPENROUTER_DAILY_THRESHOLD_MS = 5 * 60 * 1000;
const CLOUDFLARE_DAILY_CODE = 3036;
const ZAI_CODES: ReadonlySet<string> = new Set(["1308", "1310"]);
const ISO_WITH_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/;

type HeaderSource = Pick<Headers, "get">;

export interface ErrorInput {
  readonly status: number;
  readonly headers: HeaderSource;
  readonly body: string;
  readonly now: number;
}

export interface ErrorTapDeps extends TapDeps {
  readonly cooldowns?: Pick<Cooldowns, "bench">;
  /** Key values to redact from the body (the resolved keys and this request's bearer). */
  readonly secrets: readonly string[];
}

/** Reads at most `max` bytes of a body, then cancels the rest. */
export async function readBodyLimited(response: Response, max = MAX_ERROR_BODY_BYTES): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    while (size < max) {
      const read = await reader.read();
      if (read.done) break;
      parts.push(read.value);
      size += read.value.byteLength;
    }
  } catch {
    // The body broke mid-way: what arrived is still the provider's error text.
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  return new TextDecoder().decode(Buffer.concat(parts).subarray(0, max));
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** A reset in the future, within a month, as an integer epoch ms; otherwise none. */
function believable(at: number | undefined, now: number): number | undefined {
  if (at === undefined || !Number.isFinite(at) || at <= now || at - now > MAX_RESET_AHEAD_MS) return undefined;
  return Math.ceil(at);
}

/* ───────────── cloudflare-code ───────────── */

const codeItem = z.looseObject({ code: z.number() });
const cloudflareSchema = z.looseObject({ errors: z.array(z.unknown()).optional(), error: z.unknown().optional() });

function cloudflareReset(input: ErrorInput): number | undefined {
  const body = cloudflareSchema.safeParse(parseJson(input.body)).data;
  if (!body) return undefined;
  const items = [...(body.errors ?? []), body.error];
  const hit = items.some((item) => codeItem.safeParse(item).data?.code === CLOUDFLARE_DAILY_CODE);
  return hit ? nextDayStart(input.now, "UTC") : undefined;
}

/* ───────────── zai-code ───────────── */

const zaiSchema = z.looseObject({
  error: z.looseObject({ code: z.union([z.string(), z.number()]), next_flush_time: z.unknown().optional() }),
  next_flush_time: z.unknown().optional(),
  data: z.looseObject({ next_flush_time: z.unknown().optional() }).optional(),
});

function flushTime(value: unknown): number | undefined {
  const numeric = typeof value === "number" ? value : typeof value === "string" && /^\d{1,15}$/.test(value.trim()) ? Number(value.trim()) : undefined;
  if (numeric !== undefined) return numeric >= EPOCH_MS_THRESHOLD ? numeric : numeric * 1000;
  if (typeof value !== "string" || !ISO_WITH_OFFSET.test(value.trim())) return undefined;
  const parsed = Date.parse(value.trim());
  return Number.isNaN(parsed) ? undefined : parsed;
}

function zaiReset(input: ErrorInput): number | undefined {
  const body = zaiSchema.safeParse(parseJson(input.body)).data;
  if (!body || !ZAI_CODES.has(String(body.error.code))) return undefined;
  const raw = body.error.next_flush_time ?? body.next_flush_time ?? body.data?.next_flush_time;
  return believable(flushTime(raw), input.now);
}

/* ───────────── google-rpc ───────────── */

const violationSchema = z.looseObject({
  quotaId: z.string(),
  quotaMetric: z.string().optional(),
  quotaValue: z.union([z.string(), z.number()]).optional(),
});
const googleSchema = z.looseObject({
  error: z.looseObject({ details: z.array(z.looseObject({ violations: z.array(z.unknown()).optional() })).optional() }),
});

function violations(body: string): z.infer<typeof violationSchema>[] {
  const parsed = parseJson(body);
  const root = googleSchema.safeParse(Array.isArray(parsed) ? parsed[0] : parsed).data;
  const raw = (root?.error.details ?? []).flatMap((detail) => detail.violations ?? []);
  return raw.flatMap((item) => violationSchema.safeParse(item).data ?? []);
}

function googleWindow(quotaId: string): "minute" | "day" | undefined {
  if (/PerDay/i.test(quotaId)) return "day";
  return /PerMinute/i.test(quotaId) ? "minute" : undefined;
}

function googleReset(input: ErrorInput): number | undefined {
  return violations(input.body).some((item) => googleWindow(item.quotaId) === "day") ? nextDayStart(input.now, "America/Los_Angeles") : undefined;
}

function googleUnit(metric: string | undefined): LiveReading["unit"] {
  if (metric === undefined) return "requests";
  if (/input_token/i.test(metric)) return "input-tokens";
  if (/output_token/i.test(metric)) return "output-tokens";
  return /token/i.test(metric) ? "tokens" : "requests";
}

function quotaValue(value: string | number | undefined): number | undefined {
  if (typeof value === "number") return Number.isSafeInteger(value) && value >= 0 ? value : undefined;
  return value !== undefined && /^\d{1,15}$/.test(value.trim()) ? Number(value.trim()) : undefined;
}

/** Limits a provider stated in an error body (Gemini's quotaValue): shown as «límite visto», never as a Y (§8.4 rule 9). */
export function bodyReadings(parser: string, body: string): LiveReading[] {
  if (parser !== "google-rpc") return [];
  return violations(body).flatMap((item): LiveReading[] => {
    const window = googleWindow(item.quotaId);
    const limit = quotaValue(item.quotaValue);
    if (window === undefined || limit === undefined) return [];
    // The body states no reset time: the documented Pacific midnight goes on the bench, not on the reading.
    return [{ unit: googleUnit(item.quotaMetric), window, limit }];
  });
}

/* ───────────── openrouter-429 and groq-ratelimit (header parsers) ───────────── */

function openRouterReset(input: ErrorInput): number | undefined {
  if (input.status !== 429) return undefined;
  const raw = input.headers.get("x-ratelimit-reset")?.trim();
  const value = raw && /^\d{1,15}$/.test(raw) ? Number(raw) : undefined;
  const header = believable(value === undefined ? undefined : value >= EPOCH_MS_THRESHOLD ? value : value * 1000, input.now);
  if (looksLikeDailyQuota(input.body)) return header ?? nextDayStart(input.now, "UTC");
  return header !== undefined && header - input.now > OPENROUTER_DAILY_THRESHOLD_MS ? header : undefined;
}

/** Only when no requests are left: a 429 for tokens per minute must not mark the day exhausted. */
function groqReset(input: ErrorInput): number | undefined {
  if (input.status !== 429 || input.headers.get("x-ratelimit-remaining-requests")?.trim() !== "0") return undefined;
  const ms = parseDuration(input.headers.get("x-ratelimit-reset-requests") ?? "");
  return ms === undefined ? undefined : believable(input.now + ms, input.now);
}

const RESET_PARSERS: Readonly<Record<string, (input: ErrorInput) => number | undefined>> = {
  "cloudflare-code": cloudflareReset,
  "zai-code": zaiReset,
  "google-rpc": googleReset,
  "openrouter-429": openRouterReset,
  "groq-ratelimit": groqReset,
};

/** The reset a parser finds in an error response. `kilo` has no documented body, so it finds none. */
export function knownReset(parser: string, input: ErrorInput): number | undefined {
  const find = Object.hasOwn(RESET_PARSERS, parser) ? RESET_PARSERS[parser] : undefined;
  return find?.(input);
}

/* ───────────── Sanitizing ───────────── */

function cleanString(text: string, secrets: readonly string[]): string {
  // Redact before and after stripping: an escape sequence could split a key in two.
  return redactSecrets(stripTerminal(redactSecrets(text, secrets)), secrets);
}

function cleanValue(value: unknown, secrets: readonly string[]): unknown {
  if (typeof value === "string") return cleanString(value, secrets);
  if (Array.isArray(value)) return value.map((item) => cleanValue(item, secrets));
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [cleanString(key, secrets), cleanValue(item, secrets)]));
}

/** An error body with keys redacted and terminal escapes removed (inside JSON strings too). */
export function sanitizeErrorText(text: string, secrets: readonly string[]): string {
  const parsed = parseJson(text);
  return parsed === undefined ? cleanString(text, secrets) : JSON.stringify(cleanValue(parsed, secrets));
}

/* ───────────── The tap ───────────── */

function applyReset(target: TapTarget, resetsAt: number, now: number, deps: ErrorTapDeps): void {
  const model = scopedModel(target);
  const key = model === undefined ? providerKey(target.provider.id) : modelKey(target.provider.id, model);
  deps.cooldowns?.bench(key, resetsAt - now, "rate_limited");
  deps.usage?.recordBench(target.provider.id, model, { until: resetsAt, reason: "rate_limited", exhausted: true, resetsAt });
}

/** Taps a non-2xx response; the router gets the same status and headers and a sanitized, unread body. */
export async function tapError(response: Response, target: TapTarget, deps: ErrorTapDeps): Promise<Response> {
  const body = await readBodyLimited(response);
  const now = deps.clock();
  const input: ErrorInput = { status: response.status, headers: response.headers, body, now };
  const { errorBody, headers } = target.provider.liveUsage;
  const parsers = [errorBody, headers].filter((parser): parser is NonNullable<typeof parser> => parser !== undefined);
  for (const parser of parsers) {
    for (const reading of bodyReadings(parser, body)) deps.usage?.recordLive(target.provider.id, scopedModel(target), parser, reading);
  }
  const resetsAt = parsers.map((parser) => knownReset(parser, input)).find((at) => at !== undefined);
  if (resetsAt !== undefined) applyReset(target, resetsAt, now, deps);
  return new Response(sanitizeErrorText(body, deps.secrets), { status: response.status, statusText: response.statusText, headers: copyHeaders(response.headers) });
}
