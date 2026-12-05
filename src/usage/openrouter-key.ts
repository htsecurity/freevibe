import { z } from "zod";
import type { LiveReading } from "./live-parsers.js";

/**
 * OpenRouter's key endpoint (spec §8.2). Only with a key; polled at start, when `/uso` opens, after
 * an OpenRouter 429, and at most every 5 minutes while in use. Only `free_model_daily_requests` and
 * `is_free_tier` are kept; the rest of the body is dropped, and nothing reaches the model's context.
 * The URL is a constant (never from a catalog), so the key is only ever sent to openrouter.ai.
 */

export const OPENROUTER_KEY_URL = "https://openrouter.ai/api/v1/key";
/** Floor between "in use" polls. */
export const KEY_POLL_INTERVAL_MS = 5 * 60 * 1000;
/** Floor between any two polls, so a burst of 429s sends one request. */
export const KEY_POLL_MIN_GAP_MS = 30 * 1000;
const KEY_POLL_TIMEOUT_MS = 5_000;

export type KeyPollReason = "start" | "usage-panel" | "rate-limited" | "in-use";

export interface OpenRouterKeyInfo {
  readonly isFreeTier?: boolean;
  readonly freeModelDailyRequests?: number;
}

const keyInfoSchema = z.object({
  data: z.object({
    is_free_tier: z.boolean().optional(),
    free_model_daily_requests: z.number().int().nonnegative().optional(),
  }),
});

/** Keeps the two fields freevibe uses; undefined for any other shape. */
export function parseKeyInfo(body: unknown): OpenRouterKeyInfo | undefined {
  const parsed = keyInfoSchema.safeParse(body);
  if (!parsed.success) return undefined;
  const { is_free_tier: isFreeTier, free_model_daily_requests: daily } = parsed.data.data;
  if (isFreeTier === undefined && daily === undefined) return undefined;
  return {
    ...(isFreeTier !== undefined ? { isFreeTier } : {}),
    ...(daily !== undefined ? { freeModelDailyRequests: daily } : {}),
  };
}

/** The daily free-model allowance as a live reading (the endpoint gives the limit, not what is left). */
export function keyInfoReading(info: OpenRouterKeyInfo): LiveReading | undefined {
  if (info.freeModelDailyRequests === undefined || info.freeModelDailyRequests === 0) return undefined;
  return { unit: "requests", window: "day", limit: info.freeModelDailyRequests };
}

export interface KeyPollerOptions {
  readonly fetchImpl: (url: string, init: RequestInit) => Promise<Response>;
  /** Read on every poll, so a key added or removed later is honoured. */
  readonly getKey: () => string | undefined;
  readonly clock: () => number;
  readonly onInfo: (info: OpenRouterKeyInfo, at: number) => void;
  readonly timeoutMs?: number;
}

/** Decides when to call the key endpoint and calls it. Errors are swallowed and never carry the key. */
export class OpenRouterKeyPoller {
  readonly #options: KeyPollerOptions;
  #lastPollAt: number | undefined;
  #inFlight: Promise<OpenRouterKeyInfo | undefined> | undefined;

  constructor(options: KeyPollerOptions) {
    this.#options = options;
  }

  /** Whether a poll for this reason would send a request now. */
  due(reason: KeyPollReason): boolean {
    if (!this.#options.getKey()) return false;
    if (this.#lastPollAt === undefined) return true;
    const elapsed = this.#options.clock() - this.#lastPollAt;
    return elapsed >= (reason === "in-use" ? KEY_POLL_INTERVAL_MS : KEY_POLL_MIN_GAP_MS);
  }

  async poll(reason: KeyPollReason): Promise<OpenRouterKeyInfo | undefined> {
    if (this.#inFlight) return this.#inFlight;
    if (!this.due(reason)) return undefined;
    const key = this.#options.getKey();
    if (!key) return undefined;
    this.#lastPollAt = this.#options.clock();
    this.#inFlight = this.#request(key).finally(() => {
      this.#inFlight = undefined;
    });
    return this.#inFlight;
  }

  async #request(key: string): Promise<OpenRouterKeyInfo | undefined> {
    try {
      const response = await this.#options.fetchImpl(OPENROUTER_KEY_URL, {
        method: "GET",
        headers: { authorization: `Bearer ${key}` },
        redirect: "error",
        signal: AbortSignal.timeout(this.#options.timeoutMs ?? KEY_POLL_TIMEOUT_MS),
      });
      if (!response.ok) return undefined;
      const info = parseKeyInfo(await response.json());
      if (info) this.#options.onInfo(info, this.#options.clock());
      return info;
    } catch {
      return undefined;
    }
  }
}
