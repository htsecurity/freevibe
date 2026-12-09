import type { RouteCandidate } from "../../catalog/schema.js";
import { LOCAL_MODEL, routeCandidates, type TargetContext } from "../../gateway/targets.js";
import type { OllamaModelInfo } from "./ollama-native.js";

const BASE_ROUTES = {
  "freevibe/agent": "freevibe/coder",
  "freevibe/agent-fast": "freevibe/fast",
  "freevibe/agent-reasoning": "freevibe/reasoning",
} as const;

/** The agent routes built from the catalog's free routes (the picker's Automático, rápido, razonamiento). */
export const FREE_AGENT_ROUTES: readonly string[] = Object.keys(BASE_ROUTES);

export const AGENT_LOCAL_ROUTE = "freevibe/agent-local";
export const AGENT_PRIVATE_ROUTE = "freevibe/agent-private";

/** Every agent route in the order the model picker lists them (Automático first). */
export const AGENT_ROUTES = ["freevibe/agent", "freevibe/agent-fast", "freevibe/agent-reasoning", "freevibe/agent-private", "freevibe/agent-local"] as const;
export type AgentRoute = (typeof AGENT_ROUTES)[number];

export function isAgentRoute(value: string): value is AgentRoute {
  return (AGENT_ROUTES as readonly string[]).includes(value);
}

export function isLocalOllamaModel(model: string): boolean {
  return !/(?:[:-]cloud)(?::latest)?$/i.test(model.trim());
}

function unique(candidates: readonly RouteCandidate[]): RouteCandidate[] {
  const seen = new Set<string>();
  return candidates.filter(({ provider, model }) => {
    const key = `${provider}\0${model}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function deriveAgentRoutes(context: TargetContext, show?: OllamaModelInfo): Record<string, RouteCandidate[]> {
  const { config, catalog } = context;
  // SC-24: a local server another user of this computer owns is never local.
  const localProviders = catalog.providers.filter((provider) => provider.kind === "local" && !context.otherUserLocal?.has(provider.id));
  const local = config.localModel && isLocalOllamaModel(config.localModel) && show?.capabilities.includes("tools")
    ? localProviders.map(({ id }) => ({ provider: id, model: LOCAL_MODEL }))
    : [];
  const providers = new Map(catalog.providers.map((provider) => [provider.id, provider]));
  const routes: Record<string, RouteCandidate[]> = {};
  const allCloud: RouteCandidate[] = [];

  for (const [alias, base] of Object.entries(BASE_ROUTES)) {
    const cloud: RouteCandidate[] = [];
    const tagged: RouteCandidate[] = [];
    const fallback: RouteCandidate[] = [];
    const eligibleLocal: RouteCandidate[] = [];
    for (const candidate of routeCandidates(base, context) ?? []) {
      const provider = providers.get(candidate.provider);
      if (!provider) continue;
      if (provider.kind === "local") {
        if (candidate.model === LOCAL_MODEL && local.some(({ provider: id }) => id === provider.id)) eligibleLocal.push(candidate);
      } else {
        cloud.push(candidate);
        const tags = provider.models.find(({ id }) => id === candidate.model)?.tags;
        (tags?.includes("tools") ? tagged : fallback).push(candidate);
      }
    }
    allCloud.push(...cloud);
    routes[alias] = unique([...tagged, ...eligibleLocal, ...fallback]);
  }
  routes[AGENT_LOCAL_ROUTE] = local;
  routes[AGENT_PRIVATE_ROUTE] = unique([
    ...local,
    ...allCloud.filter(({ provider }) => providers.get(provider)?.privacy.trainsOnFreeTier === "no"),
  ]);
  return routes;
}
