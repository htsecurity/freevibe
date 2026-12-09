/**
 * SC-24 / F9: which providers answer on a loopback listener that another user of this computer owns.
 * The check follows the base URL, not the tier: a "paid" custom API on 127.0.0.1 gets the same check as a
 * local one, so a stored key is never sent to a port another user took. Those providers are never local or
 * private: the router skips them (targets.ts providerAvailability) and agent-local leaves them out
 * (agent-routes.ts). `me`, `none` and `unknown` change nothing.
 */
import type { Catalog, Provider } from "../catalog/schema.js";
import { loopbackHost, urlPort } from "../lib/loopback.js";
import { listenerOwner, type OwnerCheck } from "../lib/loopback-owner.js";

/** The literal address and port a local provider is connected through (`localhost` → 127.0.0.1). */
function loopbackEndpoint(baseUrl: string): { readonly host: "127.0.0.1" | "::1"; readonly port: number } | undefined {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    return undefined;
  }
  const host = loopbackHost(url);
  return host === undefined ? undefined : { host, port: urlPort(url) };
}

/** True when `provider`'s base URL is a loopback address whose listener another user of this computer owns, whatever its tier. */
export async function servedByOtherUserLocal(provider: Pick<Provider, "baseUrl">, owner: OwnerCheck = listenerOwner): Promise<boolean> {
  const endpoint = loopbackEndpoint(provider.baseUrl);
  return endpoint !== undefined && (await owner(endpoint.host, endpoint.port)) === "other";
}

export async function otherUserLocalProviders(catalog: Catalog, owner: OwnerCheck = listenerOwner): Promise<ReadonlySet<string>> {
  const checks = await Promise.all(catalog.providers.map(async (provider) => ((await servedByOtherUserLocal(provider, owner)) ? [provider.id] : [])));
  return new Set(checks.flat());
}

/**
 * SC-24 for a key about to be checked (web Conectar and the TUI /apis): true when any URL the check would
 * send it to (the base URL, as typed values fill it, and a models URL) is a loopback port another user owns.
 */
export async function keyReachesOtherUser(
  provider: Pick<Provider, "baseUrl">,
  access: { readonly baseUrl: string; readonly modelsUrl?: string } | undefined,
  owner: OwnerCheck = listenerOwner,
): Promise<boolean> {
  const urls = [provider.baseUrl, ...(access !== undefined ? [access.baseUrl, ...(access.modelsUrl !== undefined ? [access.modelsUrl] : [])] : [])];
  const answers = await Promise.all([...new Set(urls)].map((baseUrl) => servedByOtherUserLocal({ baseUrl }, owner)));
  return answers.includes(true);
}
