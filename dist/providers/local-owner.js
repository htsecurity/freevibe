import { loopbackHost, urlPort } from "../lib/loopback.js";
import { listenerOwner } from "../lib/loopback-owner.js";
/** The literal address and port a local provider is connected through (`localhost` → 127.0.0.1). */
function loopbackEndpoint(baseUrl) {
    let url;
    try {
        url = new URL(baseUrl);
    }
    catch {
        return undefined;
    }
    const host = loopbackHost(url);
    return host === undefined ? undefined : { host, port: urlPort(url) };
}
/** True when `provider`'s base URL is a loopback address whose listener another user of this computer owns, whatever its tier. */
export async function servedByOtherUserLocal(provider, owner = listenerOwner) {
    const endpoint = loopbackEndpoint(provider.baseUrl);
    return endpoint !== undefined && (await owner(endpoint.host, endpoint.port)) === "other";
}
export async function otherUserLocalProviders(catalog, owner = listenerOwner) {
    const checks = await Promise.all(catalog.providers.map(async (provider) => ((await servedByOtherUserLocal(provider, owner)) ? [provider.id] : [])));
    return new Set(checks.flat());
}
/**
 * SC-24 for a key about to be checked (web Conectar and the TUI /apis): true when any URL the check would
 * send it to (the base URL, as typed values fill it, and a models URL) is a loopback port another user owns.
 */
export async function keyReachesOtherUser(provider, access, owner = listenerOwner) {
    const urls = [provider.baseUrl, ...(access !== undefined ? [access.baseUrl, ...(access.modelsUrl !== undefined ? [access.modelsUrl] : [])] : [])];
    const answers = await Promise.all([...new Set(urls)].map((baseUrl) => servedByOtherUserLocal({ baseUrl }, owner)));
    return answers.includes(true);
}
