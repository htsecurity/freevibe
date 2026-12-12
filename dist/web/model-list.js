/**
 * The model picker's data on the wire (web spec §8.1, §2.6 ModelList): rows built from LiveModelInfo
 * (name as the TUI list disambiguates it, provider, vendor, price or free, `~` when guessed, context,
 * capability, new/expiring/superseded, tools, reasoning, Chinese, key state, privacy class), the
 * recommendations (two free, two cheap, two premium), the agent routes (agent-local disabled without a
 * local tools model) and the OpenRouter offers. Search uses model-search.ts, so the browser finds what
 * the terminal finds. With the model team off (spec 2026-12-11) there are no routes, and no provider-side
 * router (isRouterId) is recommended; routers stay in the list and the search (Más modelos…). Pure.
 */
import { AGENT_LOCAL_ROUTE, AGENT_ROUTES } from "../agent/gateway/agent-routes.js";
import { displayNames, filterModels, filterRoutes, TOP_SCORE } from "../agent/service/model-search.js";
import { groupOf, recommendModels } from "../app/model-recommendations.js";
import { isRouterId } from "../providers/live-catalog.js";
function row(model, name, privacyOf) {
    const privacy = privacyOf?.(model.ref);
    return {
        ref: model.ref, name, provider: model.providerName, vendor: model.vendor, free: model.isFree,
        inPer1M: model.inputPer1M, outPer1M: model.outputPer1M,
        ...(model.priceGuessed ? { priceGuessed: true } : {}), ...(model.priceUnknown ? { priceUnknown: true } : {}),
        ...(model.contextLength !== undefined ? { context: model.contextLength } : {}),
        ...(model.capabilitySource !== "none" ? { score: Math.round(model.coding) } : {}),
        top: model.capabilitySource !== "none" && model.coding >= TOP_SCORE,
        isNew: model.isNew, expiresSoon: model.expiresSoon, superseded: model.superseded, tools: model.supportsTools,
        reasoning: model.reasoning, chinese: model.isChinese, keyState: model.keyState, group: groupOf(model),
        ...(privacy !== undefined ? { privacy } : {}),
    };
}
function rows(models, privacyOf) {
    const names = displayNames(models);
    return models.map((model) => row(model, names.get(model.ref) ?? model.displayName, privacyOf));
}
/** Routes only with the team on: they are multi-model by design (Privado has its own control on the page). */
function routesOf(refs, facts) {
    if (!facts.team)
        return [];
    return refs.map((ref) => ({ ref, enabled: ref !== AGENT_LOCAL_ROUTE || facts.localReady }));
}
/** The models a recommendation may name: with the team off never a router (a different model answers each time). */
function recommendable(facts) {
    return facts.team ? facts.live : facts.live.filter((model) => !isRouterId(model.modelId));
}
export function modelListWire(facts) {
    const models = rows(facts.live, facts.privacyOf);
    const byRef = new Map(models.map((model) => [model.ref, model]));
    return {
        recommended: recommendModels(recommendable(facts), facts.now).flatMap(({ group, model }) => {
            const found = byRef.get(model.ref);
            return found ? [{ group, model: found }] : [];
        }),
        routes: routesOf(AGENT_ROUTES, facts),
        models,
        connectOffers: rows(facts.offers, facts.privacyOf),
        total: facts.live.length,
        ...(facts.current !== undefined ? { current: facts.current } : {}),
    };
}
/** The search box and chips (§8.2): the same filter as the TUI's /modelo list; no recommendations. */
export function searchModelList(facts, query) {
    const kept = new Set(filterModels(facts.live, query).map((model) => model.ref));
    const keptOffers = new Set(filterModels(facts.offers, query).map((model) => model.ref));
    const all = modelListWire(facts);
    return {
        recommended: [],
        routes: routesOf(filterRoutes(query), facts),
        models: all.models.filter((model) => kept.has(model.ref)),
        connectOffers: all.connectOffers.filter((model) => keptOffers.has(model.ref)),
        total: facts.live.length,
        ...(facts.current !== undefined ? { current: facts.current } : {}),
    };
}
