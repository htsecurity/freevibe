import { fetchModelList } from "./probe.js";
import { isOllamaBaseUrl, listOllamaModels, ollamaOriginOf } from "./ollama.js";
import { isPaidOnly } from "./readiness.js";
import { localApi } from "./local-api.js";
import { tr } from "../lib/lang.js";
function isZeroPrice(value) {
    if (value === undefined)
        return false;
    if (typeof value === "number")
        return value === 0;
    const trimmed = value.trim();
    return trimmed.length > 0 && Number(trimmed) === 0;
}
export function isOpenRouterFree(entry) {
    if (entry.id.endsWith(":free") || entry.id.endsWith("/free"))
        return true;
    return isZeroPrice(entry.pricing?.prompt) && isZeroPrice(entry.pricing?.completion);
}
/** Keeps the models a provider gives away for free, according to its catalog `freeFilter`. */
export function applyFreeFilter(entries, provider) {
    if (provider.tier !== undefined && isPaidOnly({ tier: provider.tier }))
        return [];
    switch (provider.freeFilter) {
        case "all":
            return entries.map((entry) => entry.id);
        case "openrouter-free":
            return entries.filter(isOpenRouterFree).map((entry) => entry.id);
        case "curated": {
            const curated = new Set(provider.models.map((model) => model.id));
            return entries.filter((entry) => curated.has(entry.id)).map((entry) => entry.id);
        }
    }
}
async function discoverOllama(provider, access, options) {
    const started = Date.now();
    const status = await listOllamaModels({
        origin: ollamaOriginOf(access.baseUrl),
        ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
        ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
    });
    const latencyMs = Date.now() - started;
    if (!status.running)
        return { ok: false, error: status.error, latencyMs };
    return { ok: true, models: applyFreeFilter(status.models.map((model) => ({ id: model.name })), provider), latencyMs };
}
/**
 * Whether a local provider is listed with Ollama's /api/tags: with the config, the same rule as the turn
 * (localApi: a custom server off Ollama's port speaks OpenAI); without it, by Ollama's port.
 */
function speaksOllama(provider, access, ctx) {
    if (provider.kind !== "local")
        return false;
    return ctx === undefined ? isOllamaBaseUrl(access.baseUrl) : localApi(provider, ctx) === "ollama";
}
/** The free models a provider offers right now, from its live model list. */
export async function discoverModels(provider, access, options = {}, ctx) {
    // A paid-only provider gives nothing away; its priced models are listed by the live catalog.
    if (isPaidOnly(provider))
        return { ok: true, models: [], latencyMs: 0 };
    if (speaksOllama(provider, access, ctx))
        return discoverOllama(provider, access, options);
    const result = await fetchModelList(provider, access, options);
    if (!result.ok) {
        return {
            ok: false,
            error: result.error ?? tr({ en: "unknown error", es: "error desconocido" }),
            latencyMs: result.latencyMs,
            ...(result.status !== undefined ? { status: result.status } : {}),
        };
    }
    if (!result.entries)
        return { ok: false, error: tr({ en: "the model list has an unexpected format", es: "la lista de modelos tiene un formato inesperado" }), latencyMs: result.latencyMs };
    return { ok: true, models: applyFreeFilter(result.entries, provider), latencyMs: result.latencyMs };
}
