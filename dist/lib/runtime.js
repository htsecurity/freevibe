import { loadCatalog } from "../catalog/load.js";
import { providerSchema } from "../catalog/schema.js";
import { allProviderEnvNames } from "../gateway/targets.js";
import { loadConfig } from "./config.js";
import { resolveKeys } from "./keys.js";
function toCatalogProvider(custom, rank) {
    return providerSchema.parse({
        id: custom.id,
        name: custom.name,
        kind: custom.tier === "local" ? "local" : "cloud",
        protocol: custom.protocol,
        tier: custom.tier,
        billing: custom.tier === "free" || custom.tier === "local" ? "never" : "possible",
        baseUrl: custom.baseUrl,
        ...(custom.keyEnv ? { keyEnv: custom.keyEnv } : { keyOptional: true }),
        urls: {
            signup: custom.baseUrl.startsWith("https://") ? custom.baseUrl : "https://openrouter.ai",
            keys: custom.baseUrl.startsWith("https://") ? custom.baseUrl : "https://openrouter.ai",
            docs: custom.baseUrl.startsWith("https://") ? custom.baseUrl : "https://openrouter.ai",
        },
        rateLimitScope: "provider",
        models: custom.models.map((m) => ({
            id: m.id,
            ...(m.label ? { label: m.label } : {}),
            tags: m.tags,
        })),
        quotas: [],
        liveUsage: {},
        summary: {
            en: `Custom ${custom.protocol} API endpoint (${custom.baseUrl}).`,
            es: `API personalizada compatible con ${custom.protocol} (${custom.baseUrl}).`,
        },
        limits: {
            en: "Configured by user.",
            es: "Configurada por el usuario.",
        },
        requiresCard: "unknown",
        requiresPhone: "unknown",
        privacy: {
            trainsOnFreeTier: "unknown",
            note: {
                en: "Depends on the custom API provider.",
                es: "Depende del proveedor de la API personalizada.",
            },
        },
        rank,
        sources: ["https://openrouter.ai"],
        verifiedAt: "2026-12-06",
        confidence: "medium",
    });
}
export function mergeCustomProviders(catalog, config) {
    if (!config.customProviders.length)
        return catalog;
    const existing = new Set(catalog.providers.map((p) => p.id));
    const extras = config.customProviders
        .filter((custom) => !existing.has(custom.id))
        .map((custom, idx) => toCatalogProvider(custom, 50 + idx));
    if (extras.length === 0)
        return catalog;
    return { ...catalog, providers: [...catalog.providers, ...extras] };
}
/** Catalog + config + the keys for every provider in the catalog (env vars win over the file). */
export async function loadRuntime() {
    const [baseCatalog, config] = await Promise.all([loadCatalog(), loadConfig()]);
    const catalog = mergeCustomProviders(baseCatalog, config);
    const keys = await resolveKeys(allProviderEnvNames(catalog));
    return { catalog, config, keys };
}
