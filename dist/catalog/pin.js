function pinnedFrom(provider) {
    return {
        kind: provider.kind,
        protocol: provider.protocol,
        tier: provider.tier,
        billing: provider.billing,
        freeFilter: provider.freeFilter,
        baseUrl: provider.baseUrl,
        modelsUrl: provider.modelsUrl,
        modelsPath: provider.modelsPath,
        keyEnv: provider.keyEnv,
        keyOptional: provider.keyOptional,
        keyPattern: provider.keyPattern,
        extraEnv: provider.extraEnv,
        headers: provider.headers,
        urls: provider.urls,
        liveUsage: provider.liveUsage,
    };
}
/**
 * Returns `updated` with every provider's endpoint, key names and links taken from the bundled
 * catalog. Providers that only the update knows about are dropped, with their route entries:
 * a new provider needs a new release. Otherwise a downloaded catalog could name any variable
 * in the user's environment (GITHUB_TOKEN, AWS_SECRET_ACCESS_KEY…) as a key, or as a URL
 * placeholder, and send it to a host of its choosing.
 */
export function pinToBundled(updated, bundled) {
    const bundledById = new Map(bundled.providers.map((provider) => [provider.id, provider]));
    const providers = updated.providers.flatMap((provider) => {
        const original = bundledById.get(provider.id);
        return original ? [{ ...provider, ...pinnedFrom(original) }] : [];
    });
    const kept = new Set(providers.map((provider) => provider.id));
    const routes = updated.routes
        .map((route) => ({ ...route, candidates: route.candidates.filter((candidate) => kept.has(candidate.provider)) }))
        .filter((route) => route.candidates.length > 0);
    return { ...updated, providers, routes };
}
