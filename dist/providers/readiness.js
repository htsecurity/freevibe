import { providerAvailability } from "../gateway/targets.js";
import { localApi } from "./local-api.js";
import { resolveModelsUrl } from "./probe.js";
/**
 * A provider is ready when its key and settings are present and it is not disabled. Local
 * providers need no key: an Ollama-API one only counts once a local model is chosen in the config
 * (routes, gateway aliases and the arena read config.localModel); a custom OpenAI-compatible local
 * server the user connected is ready once configured. Listing local models never depends on this
 * (agent/service/local-models.ts).
 */
export function readyAccess(provider, ctx) {
    const availability = providerAvailability(provider, ctx);
    if (!availability.available)
        return undefined;
    if (provider.kind === "local" && localApi(provider, ctx) === "ollama" && !ctx.config.localModel)
        return undefined;
    const listUrl = resolveModelsUrl(provider, (name) => ctx.keys[name]?.value);
    return { baseUrl: availability.baseUrl, apiKey: availability.apiKey, ...(listUrl ? { modelsUrl: listUrl } : {}) };
}
/** True when the provider has a key variable and it is filled (from the file or the environment). */
export function hasKey(provider, ctx) {
    return provider.keyEnv !== undefined && ctx.keys[provider.keyEnv] !== undefined;
}
/** Works with no key at all (anonymous, IP-limited) and has nowhere to put one. */
export function isKeyless(provider) {
    return provider.keyOptional && provider.keyEnv === undefined && provider.extraEnv.length === 0;
}
/** Sells credit only (catalog tier "paid"): no free models, and no place in the free-key wizard. */
export function isPaidOnly(provider) {
    return provider.tier === "paid";
}
/**
 * What the setup wizard should still offer: cloud providers that are not ready, plus
 * key-optional ones without a key (a key raises their limits). Paid-only providers are
 * connected on purpose from /conectar, never pushed by the free setup.
 */
export function needsSetup(provider, ctx) {
    if (provider.kind !== "cloud" || isPaidOnly(provider) || ctx.config.disabledProviders.includes(provider.id))
        return false;
    if (!isReady(provider, ctx))
        return true;
    return provider.keyOptional && provider.keyEnv !== undefined && !hasKey(provider, ctx);
}
export function isReady(provider, ctx) {
    return readyAccess(provider, ctx) !== undefined;
}
export function byRank(providers) {
    return [...providers].sort((a, b) => a.rank - b.rank);
}
export function readyProviders(ctx) {
    return byRank(ctx.catalog.providers).filter((provider) => isReady(provider, ctx));
}
export function findProvider(ctx, id) {
    const wanted = id.trim().toLowerCase();
    return ctx.catalog.providers.find((provider) => provider.id === wanted);
}
