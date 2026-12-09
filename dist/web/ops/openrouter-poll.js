import { keyInfoReading, OpenRouterKeyPoller } from "../../usage/openrouter-key.js";
const OPENROUTER_ID = "openrouter";
function openrouterKey(runtime) {
    const keyEnv = runtime.catalog.providers.find((provider) => provider.id === OPENROUTER_ID)?.keyEnv;
    return keyEnv !== undefined ? runtime.keys[keyEnv]?.value : undefined;
}
export function createOpenRouterKeyPoll(fetchImpl, clock) {
    let key;
    let store;
    const poller = new OpenRouterKeyPoller({
        fetchImpl,
        clock,
        getKey: () => key,
        onInfo: (info) => {
            const reading = keyInfoReading(info);
            if (reading !== undefined)
                store?.recordLive(OPENROUTER_ID, undefined, "openrouter-key", reading);
        },
    });
    return async (runtime, usage) => {
        key = openrouterKey(runtime);
        store = usage;
        await poller.poll("usage-panel");
    };
}
