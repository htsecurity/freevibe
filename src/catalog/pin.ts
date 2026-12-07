import type { Catalog, Provider } from "./schema.js";

/**
 * A catalog downloaded by `freevibe update` may change models, limits, quotas, costs, routes and
 * text, but not where requests, keys or the user's browser go, nor which live-usage parsers run
 * (`liveUsage` selects code paths, one of which sends the OpenRouter key to its key endpoint).
 * For every provider freevibe ships with, these fields always come from the bundled catalog:
 * changing them needs a new release. Unattended billing and the free model filter are pinned too.
 */
type PinnedFields = Pick<
  Provider,
  "kind" | "protocol" | "tier" | "billing" | "freeFilter" | "baseUrl" | "modelsUrl" | "modelsPath" | "keyEnv" | "keyOptional" | "keyPattern" | "extraEnv" | "headers" | "urls" | "liveUsage"
>;

function pinnedFrom(provider: Provider): PinnedFields {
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
export function pinToBundled(updated: Catalog, bundled: Catalog): Catalog {
  const bundledById = new Map(bundled.providers.map((provider) => [provider.id, provider]));

  const providers = updated.providers.flatMap((provider): Provider[] => {
    const original = bundledById.get(provider.id);
    return original ? [{ ...provider, ...pinnedFrom(original) }] : [];
  });

  const kept = new Set(providers.map((provider) => provider.id));
  const routes = updated.routes
    .map((route) => ({ ...route, candidates: route.candidates.filter((candidate) => kept.has(candidate.provider)) }))
    .filter((route) => route.candidates.length > 0);

  return { ...updated, providers, routes };
}
