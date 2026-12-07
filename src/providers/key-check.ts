import { z } from "zod";
import type { Provider } from "../catalog/schema.js";
import { redactSecrets } from "../lib/keys.js";
import { oneLine } from "../lib/sanitize.js";
import { OPENROUTER_KEY_URL } from "../usage/openrouter-key.js";
import { PROBE_TIMEOUT_MS, probeProvider, probeVerdict, type ProbeOptions, type ProbeResult, type ProbeVerdict, type ProviderAccess } from "./probe.js";

/**
 * Proves that a key works before it is saved. OpenRouter's model list is public, so a made-up key
 * passes it: OpenRouter is checked on its key endpoint instead, which also reports the credit.
 * Other providers keep the model-list probe, and a second anonymous request tells whether that list
 * needs a key at all; when it does not, the key is reported as not proven.
 */

const ERROR_SNIPPET_CHARS = 200;
const OPENROUTER_HOST = "openrouter.ai";
/** Google answers 400 (not 401) with this text for a bad key. */
const BAD_KEY_TEXT = /\b(?:api[ _-]?key|invalid[ _-]?key)\b/i;

export interface KeyCredit {
  /** USD limit of the key; null when it has none. */
  readonly limitUsd?: number | null;
  /** USD left under the limit; null when the key has no limit. */
  readonly remainingUsd?: number | null;
  /** USD spent with the key so far. */
  readonly usageUsd?: number;
  /** True while the account never bought credits (free models only, lower daily limit). */
  readonly isFreeTier?: boolean;
}

export interface KeyCheck {
  readonly verdict: ProbeVerdict;
  /** True only when the answer depended on the key (an anonymous request would have failed). */
  readonly proven: boolean;
  readonly latencyMs: number;
  readonly status?: number;
  readonly error?: string;
  readonly credit?: KeyCredit;
}

const creditSchema = z.object({
  data: z.object({
    limit: z.number().nullable().optional(),
    limit_remaining: z.number().nullable().optional(),
    usage: z.number().optional(),
    is_free_tier: z.boolean().optional(),
  }),
});

/** The credit fields of OpenRouter's GET /key body; undefined for any other shape. */
export function parseKeyCredit(body: unknown): KeyCredit | undefined {
  const parsed = creditSchema.safeParse(body);
  if (!parsed.success) return undefined;
  const { limit, limit_remaining: remaining, usage, is_free_tier: isFreeTier } = parsed.data.data;
  return {
    ...(limit !== undefined ? { limitUsd: limit } : {}),
    ...(remaining !== undefined ? { remainingUsd: remaining } : {}),
    ...(usage !== undefined ? { usageUsd: usage } : {}),
    ...(isFreeTier !== undefined ? { isFreeTier } : {}),
  };
}

export function isOpenRouterBase(baseUrl: string): boolean {
  try {
    return new URL(baseUrl).hostname === OPENROUTER_HOST;
  } catch {
    return false;
  }
}

async function snippetOf(response: Response): Promise<string> {
  try {
    return oneLine(await response.text(), ERROR_SNIPPET_CHARS);
  } catch {
    return "";
  }
}

/** GET https://openrouter.ai/api/v1/key. The URL is a constant, so the key only goes to openrouter.ai. */
async function checkOpenRouterKey(apiKey: string, options: ProbeOptions): Promise<KeyCheck> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? PROBE_TIMEOUT_MS;
  const started = Date.now();
  try {
    const response = await fetchImpl(OPENROUTER_KEY_URL, {
      method: "GET",
      headers: { accept: "application/json", authorization: `Bearer ${apiKey}` },
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
    const latencyMs = Date.now() - started;
    if (!response.ok) {
      const error = redactSecrets(`HTTP ${response.status}: ${await snippetOf(response)}`, [apiKey]);
      return { verdict: probeVerdict({ ok: false, status: response.status }), proven: false, latencyMs, status: response.status, error };
    }
    const credit = parseKeyCredit(await response.json().catch(() => undefined));
    return { verdict: "ok", proven: true, latencyMs, status: response.status, ...(credit ? { credit } : {}) };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    return { verdict: "unreachable", proven: false, latencyMs: Date.now() - started, error: redactSecrets(message, [apiKey]) };
  }
}

/** Like probeVerdict, but a 400 that says the key is bad counts as rejected. */
export function keyVerdict(result: Pick<ProbeResult, "ok" | "status" | "error">): ProbeVerdict {
  if (result.status === 400 && result.error !== undefined && BAD_KEY_TEXT.test(result.error)) return "rejected";
  return probeVerdict(result);
}

function fromProbe(result: ProbeResult, verdict: ProbeVerdict, proven: boolean): KeyCheck {
  return {
    verdict,
    proven,
    latencyMs: result.latencyMs,
    ...(result.status !== undefined ? { status: result.status } : {}),
    ...(result.error !== undefined ? { error: result.error } : {}),
  };
}

/** Checks a key the user typed, without spending quota. Never throws; the key never appears in errors. */
export async function verifyProviderKey(provider: Provider, access: ProviderAccess, options: ProbeOptions = {}): Promise<KeyCheck> {
  if (access.apiKey && isOpenRouterBase(access.baseUrl)) return checkOpenRouterKey(access.apiKey, options);
  const keyed = await probeProvider(provider, access, options);
  const verdict = keyVerdict(keyed);
  if (verdict !== "ok" || !access.apiKey) return fromProbe(keyed, verdict, false);
  const anonymous = await probeProvider(provider, { ...access, apiKey: undefined }, options);
  // Proven only when the provider answered and refused the anonymous request.
  return fromProbe(keyed, verdict, !anonymous.ok && anonymous.status !== undefined);
}
