/**
 * One factory for the gateway-facing parts of a session, shared by the app (AppController.open) and
 * headless `-p` runs: the window and price class of the session model, privacy, benches, the fallback
 * chain and escalation target, the spend meter and prices, and the web tools. Before it, `-p` built its
 * own subset and ran without web tools or the /maxcost ceiling.
 */
import { LOCAL_MODEL } from "../gateway/targets.js";
import type { LiveModelInfo } from "../providers/live-catalog.js";
import type { EmbeddedGateway } from "./gateway/embedded.js";
import type { AgentSessionOptions } from "./loop.js";
import { estimateCallCostUsdCached, freeByRequestedModel, pricedServedRef } from "./orchestrator/pricing.js";
import { gatewayPrivacyInput, targetPrivacy } from "./model-privacy.js";
import { escalationTarget, fallbackChain } from "./orchestrator/fallback-chain.js";
import type { LiveRolePreferences } from "./orchestrator/live-scoring.js";
import { createSessionRoute } from "./session-route.js";
import { DEFAULT_MAX_STEP_USD, gatewayModelPaid, gatewayModelProfile, gatewayModelTargets, type WindowGateway, type WindowModelInfo } from "./session-window.js";
import type { CostOf, FreeCheck, SpendMeter } from "./spend.js";
import { createWebFetchTool, createWebSearchTool, type WebHostPolicy } from "./tools/web.js";
import type { Tool } from "./types.js";

/** Providers whose `usage.cost` is documented as the USD charged; any other provider's cost field is ignored. */
const COST_REPORTING_PROVIDERS: ReadonlySet<string> = new Set(["openrouter"]);

/**
 * USD of one answer: what OpenRouter says it charged; else $0 when the model the request asked for is
 * known to be free and nothing prices the model that served it as paid (the free Kilo router answers
 * with the id of whoever served it, which no price list knows: it used to be priced at the $1/$3 guess,
 * so a session with no keys showed a cost); else the price table the model picker shows, for the model
 * that served it (or, when no list knows that id, the model asked for). A paid served model is never
 * $0 because of the id asked for.
 */
export const costOfCall: CostOf = (usage) => {
  if (usage.costUsd !== undefined && Number.isFinite(usage.costUsd) && usage.costUsd >= 0 && COST_REPORTING_PROVIDERS.has(usage.provider)) return usage.costUsd;
  if (freeByRequestedModel(usage.provider, usage.model, usage.requested)) return 0;
  return estimateCallCostUsdCached(pricedServedRef(usage.provider, usage.model, usage.requested), usage.promptTokens, usage.completionTokens, usage.cachedTokens, usage.cacheWriteTokens ?? 0);
};

/**
 * The served provider is authoritative for local connections. A model name can
 * also be a commercial model's name, or a request can be routed to a different
 * provider. Never infer a zero price from either name or requested alias.
 */
export function gatewayCost(gateway: Pick<WindowGateway, "runtime">): CostOf {
  return (usage) => {
    const served = gateway.runtime().catalog.providers.find((provider) => provider.id === usage.provider);
    return served?.kind === "local" ? 0 : costOfCall(usage);
  };
}

/**
 * The price seams of a session served by the embedded gateway (the loop, ask_advisor, run_subtask):
 * the price table, free when proven free, paid when known to be paid.
 */
export function gatewayFreeCheck(gateway: WindowGateway, liveModels: () => readonly WindowModelInfo[]): Required<FreeCheck> {
  return {
    costOf: gatewayCost(gateway),
    freeModel: (model) => gatewayModelProfile(gateway, { model }, liveModels()).free,
    paidModel: (model) => gatewayModelPaid(gateway, model, liveModels()),
  };
}

/**
 * web_search and web_fetch; `online` says whether the session may reach the network (a sandbox may be
 * offline). `hosts`: which hosts web_fetch reaches unasked and who approves the rest (default: docs only).
 */
export function webTools(online: () => boolean, hosts?: WebHostPolicy): readonly Tool<unknown>[] {
  return [createWebSearchTool({ enabled: online }), createWebFetchTool({ enabled: online, ...(hosts ? { hosts } : {}) })];
}

export interface SessionFallback {
  /** Live models of the connected APIs (the alternate coder is picked among them). */
  readonly liveModels: () => readonly LiveModelInfo[];
  readonly prefs: () => LiveRolePreferences;
  /** The architect role: last link of the chain and the escalation target. */
  readonly architect: () => string | undefined;
  /** The session's current model, read during a turn (the chain and escalation skip pinned models). */
  readonly sessionModel: () => string;
}

export interface SessionSetupDeps {
  readonly gateway: EmbeddedGateway;
  /** What live discovery knows about each model (window, free or paid); read on every request. */
  readonly windowModels: () => readonly WindowModelInfo[];
  readonly spend: SpendMeter;
  /** A3: the fallback chain as one gateway route, and escalation to the architect; absent: the bare model. */
  readonly fallback?: SessionFallback;
  readonly chatOnly?: boolean;
  /** The /ajustes step cost (USD per premium request), read live; absent: DEFAULT_MAX_STEP_USD. */
  readonly maxStepUsd?: () => number;
}

export type SessionSetup = Required<Pick<
  AgentSessionOptions,
  "transport" | "upstream" | "globalSecrets" | "bench" | "window" | "freeModel" | "paidModel" | "routeCandidates" | "premiumInputPrice" | "privacyOf" | "localAvailable" | "spend" | "costOf" | "maxStepUsd"
>> & Pick<AgentSessionOptions, "route" | "escalationModel">;

const stepUsd = (deps: SessionSetupDeps): number => deps.maxStepUsd?.() ?? DEFAULT_MAX_STEP_USD;

function fallbackOptions(deps: SessionSetupDeps, fallback: SessionFallback): Pick<AgentSessionOptions, "route" | "escalationModel"> {
  const { gateway } = deps;
  return {
    // The chosen model, a coder of another family, then the architect, as one gateway route.
    route: createSessionRoute(gateway, (chosen) => {
      const window = gatewayModelProfile(gateway, { model: chosen }, deps.windowModels(), stepUsd(deps)).window;
      const architect = fallback.architect();
      return fallbackChain({
        model: chosen, liveModels: fallback.liveModels(), prefs: fallback.prefs(), ...gatewayPrivacyInput(gateway),
        ...(architect === undefined ? {} : { architect }), ...(window === undefined ? {} : { minContext: window }),
      });
    }),
    // Never to a model less private than the session's, nor from a local or private session (privacy class).
    escalationModel: () => escalationTarget(fallback.sessionModel(), fallback.architect(), gatewayPrivacyInput(gateway)),
  };
}

/** The session options both the app and `-p` take from the gateway, the live models and the spend meter. */
export function sessionSetup(deps: SessionSetupDeps): SessionSetup {
  const { gateway } = deps;
  const profile = (model: string) => gatewayModelProfile(gateway, { model }, deps.windowModels(), stepUsd(deps));
  return {
    transport: gateway.transport,
    upstream: gateway.upstream,
    globalSecrets: gateway.secrets(),
    bench: gateway.bench,
    window: (target) => gatewayModelProfile(gateway, target, deps.windowModels(), stepUsd(deps)).window,
    maxStepUsd: () => stepUsd(deps),
    ...gatewayFreeCheck(gateway, deps.windowModels),
    routeCandidates: (model) => gatewayModelTargets(gateway, model),
    premiumInputPrice: (model) => profile(model).premiumInputPer1M,
    // The served model's own id decides for Ollama (a `:cloud` id leaves the machine); before an answer
    // names one (or the gateway sent an empty id), the `@local` placeholder stands for the configured model. A session alias (the
    // "before" of a first fallback, e.g. freevibe/agent) is the worst class of its targets.
    privacyOf: (id, model) => {
      const runtime = gateway.runtime();
      const provider = runtime.catalog.providers.find((item) => item.id === id);
      const served = model === undefined || model === "" ? undefined : model;
      if (provider) return targetPrivacy(provider, served ?? LOCAL_MODEL, runtime);
      return served === undefined ? "unknown" : gatewayPrivacyInput(gateway).privacyOf(`${id}/${served}`).privacy ?? "unknown";
    },
    localAvailable: () => deps.chatOnly !== true && gateway.localInfo()?.capabilities.includes("tools") === true,
    spend: deps.spend,
    ...(deps.fallback === undefined ? {} : fallbackOptions(deps, deps.fallback)),
  };
}
