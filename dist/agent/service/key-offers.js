import { providerAvailability } from "../../gateway/targets.js";
import { isOpenRouterBase } from "../../providers/key-check.js";
import { lastMarketIndex, marketModelsFor } from "../../providers/live-catalog.js";
/**
 * Paid OpenRouter models from the public list while OpenRouter has no key (web spec §8.1 `connectOffers`):
 * the model picker offers them with "Conectar OpenRouter y activar", and setModel opens the connect card
 * for them. Shared by the TUI's /modelo (commands/model-select.ts) and the web.
 */
/** OpenRouter, when it is in the catalog and only its key is missing. */
export function openRouterToConnect(runtime) {
    const provider = runtime.catalog.providers.find((item) => item.kind === "cloud" && isOpenRouterBase(item.baseUrl) && item.keyEnv !== undefined);
    if (!provider)
        return undefined;
    const availability = providerAvailability(provider, runtime);
    return !availability.available && availability.reason === "missing_key" ? provider : undefined;
}
export function keyOffersFor(runtime, now, market = lastMarketIndex) {
    const provider = openRouterToConnect(runtime);
    const index = provider ? market() : undefined;
    if (!provider || !index)
        return [];
    return marketModelsFor(provider, index, now).filter((model) => !model.isFree);
}
