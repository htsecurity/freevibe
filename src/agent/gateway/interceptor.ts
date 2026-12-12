import { totalmem } from "node:os";
import { z } from "zod";
import type { Provider } from "../../catalog/schema.js";
import type { Cooldowns } from "../../gateway/cooldown.js";
import { providerAvailability, type TargetContext } from "../../gateway/targets.js";
import type { FetchLike } from "../../gateway/upstream.js";
import type { UsageStore } from "../../gateway/usage.js";
import type { UpstreamEvent } from "../types.js";
import { tapError } from "./error-resets.js";
import { callOllamaNative, type LocalSettings } from "./ollama-native.js";
import { localApi } from "../../providers/local-api.js";
import { applyOutgoingQuirks } from "./quirks.js";
import { recordLiveHeaders, tapSuccess, type TapDeps, type TapTarget } from "./tap.js";
import { UpstreamTracker, type TrackedTarget, type UpstreamListener } from "./tracker.js";

/**
 * The upstream interceptor (spec §2.2): the embedded gateway's `fetchImpl`. It sits in front of the
 * unchanged router and, for each upstream attempt, in this order: tracker start → outgoing quirks →
 * (Ollama native adapter or the real fetch) → live headers → success or error tap → tracker result.
 * `init.signal` passes through unchanged. A URL that matches no provider goes out untouched.
 *
 * Wiring (S12): `setContext()` on every gateway (re)start, `attach()` right after `startGateway`
 * resolves, and `beginRequest()` before each app request (single-flight, §2.1).
 */

export interface ProviderPrefix {
  readonly provider: Provider;
  /** The resolved base URL, without trailing slashes. */
  readonly baseUrl: string;
}

export interface InterceptorDeps {
  readonly cooldowns: Cooldowns;
  readonly usage: UsageStore;
}

export interface InterceptorOptions {
  /** The real network call (tests pass a mock). */
  readonly fetchImpl?: FetchLike;
  /** Must be the gateway's clock, so a bench of `resetAt − now` ends at resetAt. */
  readonly clock?: () => number;
  readonly local?: LocalSettings;
  readonly totalMemory?: number;
  /** Interceptor problems only (a failing listener); never bodies, headers or keys. */
  readonly log?: (line: string) => void;
}

export interface UpstreamInterceptor {
  /** Pass as `fetchImpl`; safe to detach. */
  readonly fetch: FetchLike;
  setContext(ctx: TargetContext): void;
  attach(deps: InterceptorDeps): void;
  /** `/local`, `/pensar` and the `/api/show` probe (S12). */
  setLocalSettings(settings: LocalSettings): void;
  subscribe(listener: UpstreamListener): () => void;
  /** Call before each app request: attempts count from 1 again. */
  beginRequest(): void;
  /** The target of the latest attempt, kept while its stream is open (the stall guard benches it). */
  current(): TrackedTarget | undefined;
}

/** Every available provider's resolved base URL (the `providerAvailability` substitution of targets.ts), longest first. */
export function providerPrefixes(ctx: TargetContext): ProviderPrefix[] {
  const prefixes = ctx.catalog.providers.flatMap((provider): ProviderPrefix[] => {
    const availability = providerAvailability(provider, ctx);
    return availability.available ? [{ provider, baseUrl: availability.baseUrl.replace(/\/+$/, "") }] : [];
  });
  return prefixes.sort((a, b) => b.baseUrl.length - a.baseUrl.length);
}

/** URL → provider by the longest base URL that prefixes it on a path boundary. */
export function matchProvider(url: string, prefixes: readonly ProviderPrefix[]): ProviderPrefix | undefined {
  return prefixes.find((entry) => url === entry.baseUrl || url.startsWith(`${entry.baseUrl}/`) || url.startsWith(`${entry.baseUrl}?`));
}

const modelSchema = z.looseObject({ model: z.string().min(1) });

function requestModel(body: RequestInit["body"]): string | undefined {
  if (typeof body !== "string") return undefined;
  try {
    return modelSchema.safeParse(JSON.parse(body)).data?.model;
  } catch {
    return undefined;
  }
}

function bearerOf(headers: RequestInit["headers"]): string[] {
  const value = new Headers(headers).get("authorization");
  const token = value?.replace(/^Bearer\s+/i, "").trim();
  return token ? [token] : [];
}

interface State {
  prefixes: readonly ProviderPrefix[];
  secrets: readonly string[];
  deps: InterceptorDeps | undefined;
  local: LocalSettings;
  /** Local providers that speak Ollama's API (localApi). */
  nativeLocal: ReadonlySet<string>;
}

export function createUpstreamInterceptor(options: InterceptorOptions = {}): UpstreamInterceptor {
  const realFetch: FetchLike = options.fetchImpl ?? ((input, init) => fetch(input, init));
  const clock = options.clock ?? Date.now;
  const totalMemory = options.totalMemory ?? totalmem();
  const tracker = new UpstreamTracker(options.log);
  const state: State = { prefixes: [], secrets: [], deps: undefined, local: options.local ?? {}, nativeLocal: new Set() };

  const send = (entry: ProviderPrefix, url: string, init: RequestInit): Promise<Response> => {
    // Ollama's native /api/chat only for an Ollama-API provider; a custom local server is OpenAI-compatible.
    const native = state.nativeLocal.has(entry.provider.id) && url === `${entry.baseUrl}/chat/completions`;
    return native ? callOllamaNative(entry.baseUrl, init, { fetchImpl: realFetch, settings: state.local, totalMemory }) : realFetch(url, init);
  };

  const intercept: FetchLike = async (url, init) => {
    const entry = matchProvider(url, state.prefixes);
    const model = requestModel(init.body);
    if (!entry || model === undefined) return realFetch(url, init);
    const { provider } = entry;
    const target: TapTarget = { provider, model };
    tracker.start(provider.id, model);
    const body = typeof init.body === "string" ? applyOutgoingQuirks(init.body, provider.id) : init.body;
    const response = await send(entry, url, { ...init, body });
    const deps: TapDeps = {
      clock,
      onServed: (served) => tracker.served(provider.id, model, served),
      ...(state.deps ? { usage: state.deps.usage } : {}),
    };
    recordLiveHeaders(response.headers, response.status, target, deps);
    const tapped = response.ok
      ? await tapSuccess(response, target, deps)
      : await tapError(response, target, { ...deps, secrets: [...state.secrets, ...bearerOf(init.headers)], ...(state.deps ? { cooldowns: state.deps.cooldowns } : {}) });
    tracker.result(provider.id, model, response.status);
    return tapped;
  };

  return {
    fetch: intercept,
    setContext(ctx) {
      state.prefixes = providerPrefixes(ctx);
      state.nativeLocal = new Set(ctx.catalog.providers.filter((provider) => provider.kind === "local" && localApi(provider, ctx) === "ollama").map(({ id }) => id));
      state.secrets = Object.values(ctx.keys).map((key) => key.value);
    },
    attach(deps) {
      state.deps = deps;
    },
    setLocalSettings(settings) {
      state.local = settings;
    },
    subscribe: (listener) => tracker.subscribe(listener),
    beginRequest: () => tracker.beginRequest(),
    current: () => tracker.current(),
  };
}

export type { LocalSettings, TrackedTarget, UpstreamEvent };
