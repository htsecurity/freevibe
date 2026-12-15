import { providerKey } from "./cooldown.js";
import { knownAliases, providerAvailability, routeCandidates, LOCAL_MODEL } from "./targets.js";
/** Ids a tool can send as `model`: aliases first, then "<provider>/<model>" for ready providers. */
export function listModelIds(ctx) {
    if (ctx.aliasesOnly)
        return knownAliases(ctx);
    const direct = ctx.catalog.providers
        .filter((provider) => providerAvailability(provider, ctx).available)
        .flatMap((provider) => {
        const models = provider.models.map((model) => model.id);
        const local = provider.kind === "local" && ctx.config.localModel ? [ctx.config.localModel] : [];
        return [...new Set([...local, ...models])].map((model) => `${provider.id}/${model}`);
    });
    return [...knownAliases(ctx), ...direct];
}
export function buildStatus(ctx, cooldowns, usage, info) {
    const active = cooldowns.active();
    const providers = [...ctx.catalog.providers]
        .sort((a, b) => a.rank - b.rank)
        .map((provider) => {
        const availability = providerAvailability(provider, ctx);
        const keySource = provider.keyEnv ? ctx.keys[provider.keyEnv]?.source : undefined;
        const benched = active
            .filter((entry) => entry.key === providerKey(provider.id) || entry.key.startsWith(`m:${provider.id}/`))
            .map((entry) => {
            const isProvider = entry.key === providerKey(provider.id);
            return {
                scope: isProvider ? "provider" : "model",
                ...(isProvider ? {} : { model: entry.key.slice(`m:${provider.id}/`.length) }),
                remainingMs: Math.max(0, entry.until - info.now),
                reason: entry.reason,
            };
        });
        return {
            id: provider.id,
            name: provider.name,
            kind: provider.kind,
            available: availability.available,
            ...(availability.available ? {} : { reason: availability.reason }),
            ...(keySource ? { keySource } : {}),
            summary: provider.summary,
            rank: provider.rank,
            signupUrl: provider.urls.signup,
            benched,
        };
    });
    const routes = knownAliases(ctx).map((alias) => {
        const route = ctx.catalog.routes.find((item) => item.alias === alias);
        const candidates = (routeCandidates(alias, ctx) ?? []).map((candidate) => {
            const provider = ctx.catalog.providers.find((item) => item.id === candidate.provider);
            const model = candidate.model === LOCAL_MODEL ? (ctx.config.localModel ?? LOCAL_MODEL) : candidate.model;
            const ready = Boolean(provider && providerAvailability(provider, ctx).available && model !== LOCAL_MODEL);
            return {
                provider: candidate.provider,
                model,
                ready,
                remainingMs: Math.max(cooldowns.remaining(candidate.provider, model), 0),
            };
        });
        return {
            alias,
            description: route?.description ?? { en: "Custom route from your config", es: "Ruta personalizada de tu configuración" },
            candidates,
        };
    });
    // A direct, explicitly selected catalog model is the only quick-chat
    // image destination. An alias or fallback must never inherit an image.
    const models = listModelIds(ctx);
    const known = new Set(models);
    const aliases = new Set(knownAliases(ctx));
    const imageModels = ctx.aliasesOnly ? [] : ctx.catalog.providers.flatMap(provider => provider.models.filter(m => m.tags.includes("vision")).map(m => provider.id + "/" + m.id)
        .filter(id => known.has(id) && !aliases.has(id)));
    return {
        name: "freevibe",
        version: info.version,
        baseUrl: info.baseUrl,
        catalogVerifiedAt: ctx.catalog.verifiedAt,
        providers,
        routes,
        usageToday: usage.today(),
        models,
        ...(imageModels.length ? { imageModels } : {}),
    };
}
