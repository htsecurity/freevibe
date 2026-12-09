/**
 * The model picker's data on the wire (web spec §8.1, §2.6 ModelList): rows built from LiveModelInfo
 * (name as the TUI list disambiguates it, provider, vendor, price or free, `~` when guessed, context,
 * capability, new/expiring/superseded, tools, reasoning, Chinese, key state, privacy class), the
 * recommendations (two free, two cheap, two premium), the agent routes (agent-local disabled without a
 * local tools model) and the OpenRouter offers. Search uses model-search.ts, so the browser finds what
 * the terminal finds. Pure.
 */
import { AGENT_LOCAL_ROUTE, AGENT_ROUTES, type AgentRoute } from "../agent/gateway/agent-routes.js";
import { displayNames, filterModels, filterRoutes, TOP_SCORE } from "../agent/service/model-search.js";
import { groupOf, recommendModels } from "../app/model-recommendations.js";
import type { LiveModelInfo } from "../providers/live-catalog.js";
import type { PrivacyClass } from "../usage/types.js";
import type { ModelListWire, ModelRowWire, RouteRowWire } from "./protocol-models.js";

export type { ModelListWire, ModelRowWire, RouteRowWire } from "./protocol-models.js";

export interface ModelListFacts {
  readonly live: readonly LiveModelInfo[];
  readonly offers: readonly LiveModelInfo[];
  readonly now: number;
  /** A local model with tools is ready (agent-local is enabled). */
  readonly localReady: boolean;
  readonly privacyOf?: (ref: string) => PrivacyClass | undefined;
  readonly current?: string;
}

function row(model: LiveModelInfo, name: string, privacyOf: ModelListFacts["privacyOf"]): ModelRowWire {
  const privacy = privacyOf?.(model.ref);
  return {
    ref: model.ref, name, provider: model.providerName, vendor: model.vendor, free: model.isFree,
    inPer1M: model.inputPer1M, outPer1M: model.outputPer1M,
    ...(model.priceGuessed ? { priceGuessed: true as const } : {}), ...(model.priceUnknown ? { priceUnknown: true as const } : {}),
    ...(model.contextLength !== undefined ? { context: model.contextLength } : {}),
    ...(model.capabilitySource !== "none" ? { score: Math.round(model.coding) } : {}),
    top: model.capabilitySource !== "none" && model.coding >= TOP_SCORE,
    isNew: model.isNew, expiresSoon: model.expiresSoon, superseded: model.superseded, tools: model.supportsTools,
    reasoning: model.reasoning, chinese: model.isChinese, keyState: model.keyState, group: groupOf(model),
    ...(privacy !== undefined ? { privacy } : {}),
  };
}

function rows(models: readonly LiveModelInfo[], privacyOf: ModelListFacts["privacyOf"]): readonly ModelRowWire[] {
  const names = displayNames(models);
  return models.map((model) => row(model, names.get(model.ref) ?? model.displayName, privacyOf));
}

function routesOf(refs: readonly AgentRoute[], localReady: boolean): readonly RouteRowWire[] {
  return refs.map((ref) => ({ ref, enabled: ref !== AGENT_LOCAL_ROUTE || localReady }));
}

export function modelListWire(facts: ModelListFacts): ModelListWire {
  const models = rows(facts.live, facts.privacyOf);
  const byRef = new Map(models.map((model) => [model.ref, model]));
  return {
    recommended: recommendModels(facts.live, facts.now).flatMap(({ group, model }) => {
      const found = byRef.get(model.ref);
      return found ? [{ group, model: found }] : [];
    }),
    routes: routesOf(AGENT_ROUTES, facts.localReady),
    models,
    connectOffers: rows(facts.offers, facts.privacyOf),
    total: facts.live.length,
    ...(facts.current !== undefined ? { current: facts.current } : {}),
  };
}

/** The search box and chips (§8.2): the same filter as the TUI's /modelo list; no recommendations. */
export function searchModelList(facts: ModelListFacts, query: string): ModelListWire {
  const kept = new Set(filterModels(facts.live, query).map((model) => model.ref));
  const keptOffers = new Set(filterModels(facts.offers, query).map((model) => model.ref));
  const all = modelListWire(facts);
  return {
    recommended: [],
    routes: routesOf(filterRoutes(query), facts.localReady),
    models: all.models.filter((model) => kept.has(model.ref)),
    connectOffers: all.connectOffers.filter((model) => keptOffers.has(model.ref)),
    total: facts.live.length,
    ...(facts.current !== undefined ? { current: facts.current } : {}),
  };
}
