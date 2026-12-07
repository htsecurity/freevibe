import { totalmem } from "node:os";
import { modelKey, providerKey, type CooldownEntry, type Cooldowns } from "../../gateway/cooldown.js";
import type { FailureKind } from "../../gateway/retry.js";
import { startGateway, type RunningGateway } from "../../gateway/server.js";
import type { RouteCandidate } from "../../catalog/schema.js";
import { candidatesForModels, providerEnvNames, type TargetContext } from "../../gateway/targets.js";
import type { FetchLike } from "../../gateway/upstream.js";
import { marketReasoningEfforts } from "../../gateway/effort.js";
import { lastMarketIndex, lastModelCapabilities } from "../../providers/live-catalog.js";
import { setUsageSource, type UsageStore } from "../../gateway/usage.js";
import { newToken } from "../../lib/config.js";
import { freevibePaths } from "../../lib/paths.js";
import { loadRuntime, type Runtime } from "../../lib/runtime.js";
import { stripTerminal } from "../../lib/sanitize.js";
import { VERSION } from "../../version.js";
import { LoopbackTransport } from "../client/loopback.js";
import { SingleFlight } from "../client/transport.js";
import { globalSecretsFrom } from "../fs/secret-set.js";
import type { BenchTarget, UpstreamFeed } from "../loop.js";
import type { Transport } from "../types.js";
import { deriveAgentRoutes, isLocalOllamaModel } from "./agent-routes.js";
import { createUpstreamInterceptor } from "./interceptor.js";
import { ollamaLoopbackOrigin, ollamaRunningWindow, showOllamaModel } from "./ollama-live.js";
import { resolveNumCtx, type LocalSettings, type OllamaModelInfo } from "./ollama-native.js";

const LONG_BENCH = 10 * 60_000;

export interface EmbeddedOptions {
  readonly load?: () => Promise<Runtime>;
  readonly usagePath?: string | false;
  readonly local?: LocalSettings;
  readonly fetchImpl?: FetchLike;
  readonly deriveRoutes?: boolean;
  readonly clock?: () => number;
}

export interface EmbeddedGateway {
  readonly transport: Transport;
  readonly upstream: UpstreamFeed;
  runtime(): Runtime;
  cooldowns(): Cooldowns;
  usage(): UsageStore;
  port(): number;
  secrets(): readonly string[];
  log(): readonly string[];
  localInfo(): OllamaModelInfo | undefined;
  localWindow(): number | undefined;
  refreshLocalWindow(): Promise<void>;
  restart(local?: LocalSettings): Promise<void>;
  close(): Promise<void>;
  bench(target: BenchTarget, ms: number, reason: FailureKind): void;
  /**
   * Registers (or replaces) an in-memory route: `models` in order (aliases expand to their candidates).
   * The router walks it like any alias, skipping benched targets. It survives restart(), never close().
   */
  setSessionRoute(alias: string, models: readonly string[]): void;
  clearSessionRoute(alias: string): void;
}

interface GatewayState {
  readonly runtime: Runtime;
  readonly context: TargetContext;
  readonly gateway: RunningGateway;
  readonly transport: Transport;
  readonly settings: LocalSettings;
  readonly localBase?: string;
  readonly localModel?: string;
  readonly initialWindow?: number;
}

function credentialsChanged(key: string, before: Runtime, after: Runtime): boolean {
  const providerId = key.slice(2).split("/", 1)[0];
  const provider = after.catalog.providers.find(({ id }) => id === providerId);
  return !provider || providerEnvNames(provider).some((name) => before.keys[name]?.value !== after.keys[name]?.value);
}

/**
 * Only a rate limit on a provider whose limits are shared benches the whole provider (as the router
 * does): an empty or broken answer from one model says nothing about the provider's other models.
 */
function keyFor(runtime: Runtime, target: BenchTarget, reason: FailureKind): string {
  const shared = runtime.catalog.providers.find(({ id }) => id === target.provider)?.rateLimitScope === "provider";
  return shared && reason === "rate_limited" ? providerKey(target.provider) : modelKey(target.provider, target.model);
}

export async function startEmbeddedGateway(options: EmbeddedOptions = {}): Promise<EmbeddedGateway> {
  const token = newToken();
  const clock = options.clock ?? Date.now;
  const messages: string[] = [];
  const log = (line: string): void => {
    messages.push(stripTerminal(line).slice(0, 500));
    if (messages.length > 50) messages.shift();
  };
  const upstreamFetch: FetchLike = options.fetchImpl ?? ((url, init) => fetch(url, { ...init, redirect: "error" }));
  const interceptor = createUpstreamInterceptor({ fetchImpl: upstreamFetch, clock, log });
  const lock = new SingleFlight();
  const lifecycleSignal = new AbortController().signal;
  let settings = options.local ?? {};
  let closed = false;
  let window: number | undefined;
  let sessionRoutes: Readonly<Record<string, readonly RouteCandidate[]>> = {};

  const start = async (runtime: Runtime, localSettings: LocalSettings, carried?: { readonly entries: CooldownEntry[]; readonly previous: Runtime }): Promise<GatewayState> => {
    const provider = runtime.catalog.providers.find(({ kind, id }) => kind === "local" && !runtime.config.disabledProviders.includes(id));
    const localBase = provider && ollamaLoopbackOrigin(provider.baseUrl) ? provider.baseUrl : undefined;
    const localModel = runtime.config.localModel;
    const show = localBase && localModel ? await showOllamaModel(localBase, localModel, upstreamFetch) : undefined;
    const local: LocalSettings = { ...(localSettings.numCtx ? { numCtx: localSettings.numCtx } : {}), ...(localSettings.thinking !== undefined ? { thinking: localSettings.thinking } : {}), ...(show ? { show } : {}) };
    const routes = options.deriveRoutes === false || runtime.aliasesOnly ? {} : deriveAgentRoutes(runtime, show);
    const context: TargetContext = {
      ...runtime,
      config: { ...runtime.config, host: "127.0.0.1", port: 0, token, allowedOrigins: [], routes: { ...runtime.config.routes, ...routes } },
      sessionRoutes: () => sessionRoutes,
    };
    const localProviders = new Set(runtime.catalog.providers.filter(({ kind }) => kind === "local").map(({ id }) => id));
    const usagePath = options.usagePath === false ? undefined : options.usagePath ?? freevibePaths().usage;
    setUsageSource("app");
    const gateway = await startGateway({
      ...context,
      reasoningEfforts: marketReasoningEfforts(lastMarketIndex),
      anthropicCapabilities: (target) => lastModelCapabilities(target.provider.id, target.model),
      version: VERSION,
      clock,
      fetchImpl: interceptor.fetch,
      dashboardHtml: "",
      log,
      ...(usagePath === undefined ? {} : { usagePath }),
    });
    interceptor.setContext(context);
    interceptor.setLocalSettings(local);
    interceptor.attach(gateway);
    const now = clock();
    if (carried) {
      for (const entry of carried.entries) {
        if (!credentialsChanged(entry.key, carried.previous, runtime)) gateway.cooldowns.bench(entry.key, entry.until - now, entry.reason);
      }
    } else {
      for (const event of gateway.usage.events(now - 48 * 60 * 60_000)) {
        if (event.k !== "bench" || event.until - event.t < LONG_BENCH) continue;
        gateway.cooldowns.bench(event.m === undefined ? providerKey(event.p) : modelKey(event.p, event.m), event.until - now, event.reason);
      }
    }
    return {
      runtime, context, gateway, settings: local,
      transport: new LoopbackTransport({ baseUrl: gateway.baseUrl, token, isLocalProvider: (id) => localProviders.has(id) }),
      ...(localBase ? { localBase } : {}),
      ...(localModel ? { localModel } : {}),
      ...(show ? { initialWindow: resolveNumCtx(local, totalmem()) } : {}),
    };
  };

  const load = options.load ?? loadRuntime;
  let state = await start(await load(), settings);
  return {
    upstream: interceptor,
    transport: {
      async *send(request, signal) {
        const release = await lock.acquire(signal);
        if (!release) {
          yield { type: "error", error: { kind: "aborted" } };
          return;
        }
        try {
          if (closed) {
            yield { type: "error", error: { kind: "network", message: "The embedded gateway is closed." } };
            return;
          }
          const directLocal = state.context.aliasesOnly ? undefined
            : state.context.catalog.providers.find(({ id, kind }) => kind === "local" && request.model.startsWith(`${id}/`));
          if (directLocal) {
            const model = request.model.slice(directLocal.id.length + 1);
            const local = isLocalOllamaModel(model)
              ? await showOllamaModel(directLocal.baseUrl, model, upstreamFetch)
              : undefined;
            if (!local?.capabilities.includes("tools")) {
              yield { type: "error", error: { kind: "network", message: "Choose a local Ollama model with tool support." } };
              return;
            }
            interceptor.setLocalSettings({ ...state.settings, show: local });
          } else {
            interceptor.setLocalSettings(state.settings);
          }
          interceptor.beginRequest();
          yield* state.transport.send(request, signal);
        } finally {
          release();
        }
      },
    },
    runtime: () => state.runtime,
    cooldowns: () => state.gateway.cooldowns,
    usage: () => state.gateway.usage,
    port: () => state.gateway.port,
    secrets: () => globalSecretsFrom({ keys: state.runtime.keys, configToken: state.runtime.config.token, ephemeralToken: token }),
    log: () => [...messages],
    localInfo: () => state.settings.show,
    localWindow: () => window ?? state.initialWindow,
    async refreshLocalWindow() {
      const current = state;
      if (!current.localBase || !current.localModel) return;
      const observed = await ollamaRunningWindow(current.localBase, current.localModel, upstreamFetch);
      if (state === current && observed !== undefined) window = observed;
    },
    async restart(local = settings) {
      const release = await lock.acquire(lifecycleSignal);
      try {
        if (closed) throw new Error("The embedded gateway is closed.");
        const runtime = await load();
        const old = state;
        const entries = old.gateway.cooldowns.active();
        const next = await start(runtime, local, { entries, previous: old.runtime });
        state = next;
        settings = local;
        window = undefined;
        await old.gateway.close();
      } finally {
        release?.();
      }
    },
    async close() {
      const release = await lock.acquire(lifecycleSignal);
      try {
        if (closed) return;
        closed = true;
        await state.gateway.close();
      } finally {
        release?.();
      }
    },
    setSessionRoute(alias, models) {
      sessionRoutes = { ...sessionRoutes, [alias]: candidatesForModels(models, state.context) };
    },
    clearSessionRoute(alias) {
      sessionRoutes = Object.fromEntries(Object.entries(sessionRoutes).filter(([name]) => name !== alias));
    },
    bench(target, ms, reason) {
      const key = keyFor(state.runtime, target, reason);
      state.gateway.cooldowns.bench(key, ms, reason);
      if (ms < LONG_BENCH) return;
      const model = key.startsWith("m:") ? target.model : undefined;
      state.gateway.usage.recordBench(target.provider, model, { until: clock() + ms, reason, exhausted: reason === "rate_limited" });
    },
  };
}
