import { totalmem } from "node:os";
import { modelKey, providerKey, type CooldownEntry, type Cooldowns } from "../../gateway/cooldown.js";
import type { FailureKind } from "../../gateway/retry.js";
import { startGateway, type RunningGateway } from "../../gateway/server.js";
import type { RouteCandidate } from "../../catalog/schema.js";
import { candidatesForModels, providerEnvNames, type TargetContext } from "../../gateway/targets.js";
import type { FetchLike } from "../../gateway/upstream.js";
import { marketReasoningEfforts } from "../../gateway/effort.js";
import { lastMarketIndex, lastModelCapabilities } from "../../providers/live-catalog.js";
import type { UsageStore } from "../../gateway/usage.js";
import { newToken } from "../../lib/config.js";
import { freevibePaths } from "../../lib/paths.js";
import { listenerOwner, type OwnerCheck } from "../../lib/loopback-owner.js";
import { loadRuntime, type Runtime } from "../../lib/runtime.js";
import { otherUserLocalProviders } from "../../providers/local-owner.js";
import { safeLabel, stripTerminal } from "../../lib/sanitize.js";
import { uiFormat } from "../../lib/safe-text.js";
import { enabledOllamaProvider, localApi } from "../../providers/local-api.js";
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
/** The longest model name the local-tools error repeats. */
const MODEL_NAME_MAX = 120;
/** A direct local Ollama model without the tools capability: the turn ends with this, in the user's language. */
const LOCAL_NO_TOOLS = {
  en: "The local model {m} cannot use tools: pick another with /model",
  es: "El modelo local {m} no sabe usar herramientas: elige otro con /modelo",
} as const;

export interface EmbeddedOptions {
  readonly load?: () => Promise<Runtime>;
  readonly usagePath?: string | false;
  readonly local?: LocalSettings;
  readonly fetchImpl?: FetchLike;
  readonly deriveRoutes?: boolean;
  readonly clock?: () => number;
  /**
   * SC-24: who owns a loopback listener, for recheckLocalOwners. Default: the real check, unless `load` is
   * injected (tests), where no listener is probed without an injected owner.
   */
  readonly owner?: OwnerCheck;
  /** How long a stream may take to show its first data line (default the router's 60 s); tests shorten it. */
  readonly firstDataTimeoutMs?: number;
  /** The longest patient wait for a first data line (default the router's 180 s); tests shorten it. */
  readonly patientFirstDataMaxMs?: number;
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
  /**
   * SC-24 / F9: asks again which local providers another user of this computer serves (the owner check
   * caches 30 s) and, when that changed, rebuilds the routes so none of them is local or private. Called
   * when a session opens. True when the set changed.
   */
  recheckLocalOwners(): Promise<boolean>;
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

const sameMembers = (a: ReadonlySet<string>, b: ReadonlySet<string>): boolean => a.size === b.size && [...a].every((id) => b.has(id));

/** The runtime with `otherUserLocal` replaced (absent when empty, as loadRuntime builds it). */
function withOtherUserLocal(runtime: Runtime, otherUserLocal: ReadonlySet<string>): Runtime {
  const rest: Runtime = { ...runtime };
  delete rest.otherUserLocal;
  return otherUserLocal.size > 0 ? { ...rest, otherUserLocal } : rest;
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
    // The Ollama-API provider (a custom OpenAI-compatible local server has no /api/show to probe).
    const provider = enabledOllamaProvider(runtime);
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
    const gateway = await startGateway({
      ...context,
      reasoningEfforts: marketReasoningEfforts(lastMarketIndex),
      anthropicCapabilities: (target) => lastModelCapabilities(target.provider.id, target.model),
      version: VERSION,
      clock,
      fetchImpl: interceptor.fetch,
      dashboardHtml: "",
      usageSource: "app",
      log,
      ...(usagePath === undefined ? {} : { usagePath }),
      ...(options.firstDataTimeoutMs === undefined ? {} : { firstDataTimeoutMs: options.firstDataTimeoutMs }),
      ...(options.patientFirstDataMaxMs === undefined ? {} : { patientFirstDataMaxMs: options.patientFirstDataMaxMs }),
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
          // Only an Ollama-API model is probed (/api/show); a custom local server's model goes as it is (/v1/chat/completions).
          const directLocal = state.context.aliasesOnly ? undefined
            : state.context.catalog.providers.find((item) => item.kind === "local" && request.model.startsWith(`${item.id}/`) && localApi(item, state.context) === "ollama");
          if (directLocal) {
            const model = request.model.slice(directLocal.id.length + 1);
            const local = isLocalOllamaModel(model)
              ? await showOllamaModel(directLocal.baseUrl, model, upstreamFetch)
              : undefined;
            if (!local?.capabilities.includes("tools")) {
              yield { type: "error", error: { kind: "network", message: uiFormat(LOCAL_NO_TOOLS, { m: safeLabel(model, MODEL_NAME_MAX) }) } };
              return;
            }
            if(request.images?.length&&!local.capabilities.includes("vision")){
              yield {type:"error",error:{kind:"http",status:400,message:"The current local model has no image input."}};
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
    async recheckLocalOwners() {
      const owner = options.owner ?? (options.load ? undefined : listenerOwner);
      if (!owner) return false;
      const release = await lock.acquire(lifecycleSignal);
      try {
        if (closed) return false;
        const old = state;
        const others = await otherUserLocalProviders(old.runtime.catalog, owner);
        if (sameMembers(others, old.runtime.otherUserLocal ?? new Set())) return false;
        state = await start(withOtherUserLocal(old.runtime, others), settings, { entries: old.gateway.cooldowns.active(), previous: old.runtime });
        window = undefined;
        await old.gateway.close();
        return true;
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
