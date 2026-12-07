import { LOCAL_MODEL, routeCandidates } from "../../gateway/targets.js";
const BASE_ROUTES = {
    "freevibe/agent": "freevibe/coder",
    "freevibe/agent-fast": "freevibe/fast",
    "freevibe/agent-reasoning": "freevibe/reasoning",
};
/** The agent routes built from the catalog's free routes (the picker's Automático, rápido, razonamiento). */
export const FREE_AGENT_ROUTES = Object.keys(BASE_ROUTES);
export const AGENT_LOCAL_ROUTE = "freevibe/agent-local";
export const AGENT_PRIVATE_ROUTE = "freevibe/agent-private";
export function isLocalOllamaModel(model) {
    return !/(?:[:-]cloud)(?::latest)?$/i.test(model.trim());
}
function unique(candidates) {
    const seen = new Set();
    return candidates.filter(({ provider, model }) => {
        const key = `${provider}\0${model}`;
        if (seen.has(key))
            return false;
        seen.add(key);
        return true;
    });
}
export function deriveAgentRoutes(context, show) {
    const { config, catalog } = context;
    const localProviders = catalog.providers.filter((provider) => provider.kind === "local");
    const local = config.localModel && isLocalOllamaModel(config.localModel) && show?.capabilities.includes("tools")
        ? localProviders.map(({ id }) => ({ provider: id, model: LOCAL_MODEL }))
        : [];
    const providers = new Map(catalog.providers.map((provider) => [provider.id, provider]));
    const routes = {};
    const allCloud = [];
    for (const [alias, base] of Object.entries(BASE_ROUTES)) {
        const cloud = [];
        const tagged = [];
        const fallback = [];
        const eligibleLocal = [];
        for (const candidate of routeCandidates(base, context) ?? []) {
            const provider = providers.get(candidate.provider);
            if (!provider)
                continue;
            if (provider.kind === "local") {
                if (candidate.model === LOCAL_MODEL && local.some(({ provider: id }) => id === provider.id))
                    eligibleLocal.push(candidate);
            }
            else {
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
