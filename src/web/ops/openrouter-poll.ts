/**
 * "Actualizar" in Uso y cuotas asks OpenRouter's key endpoint, as the TUI's `/uso` refresh does
 * (`poller.poll("usage-panel")`), and records its daily free-model allowance as a live reading in the
 * running gateway's usage store. One poller per plane, so repeated clicks keep its 30 s minimum gap; the
 * key goes only to the poller's constant openrouter.ai URL (S8-R2-01).
 */
import type { FetchLike } from "../../gateway/upstream.js";
import type { UsageStore } from "../../gateway/usage.js";
import type { Runtime } from "../../lib/runtime.js";
import { keyInfoReading, OpenRouterKeyPoller } from "../../usage/openrouter-key.js";

const OPENROUTER_ID = "openrouter";

export type OpenRouterKeyPoll = (runtime: Runtime, usage: Pick<UsageStore, "recordLive">) => Promise<void>;

function openrouterKey(runtime: Runtime): string | undefined {
  const keyEnv = runtime.catalog.providers.find((provider) => provider.id === OPENROUTER_ID)?.keyEnv;
  return keyEnv !== undefined ? runtime.keys[keyEnv]?.value : undefined;
}

export function createOpenRouterKeyPoll(fetchImpl: FetchLike, clock: () => number): OpenRouterKeyPoll {
  let key: string | undefined;
  let store: Pick<UsageStore, "recordLive"> | undefined;
  const poller = new OpenRouterKeyPoller({
    fetchImpl,
    clock,
    getKey: () => key,
    onInfo: (info) => {
      const reading = keyInfoReading(info);
      if (reading !== undefined) store?.recordLive(OPENROUTER_ID, undefined, "openrouter-key", reading);
    },
  });
  return async (runtime, usage) => {
    key = openrouterKey(runtime);
    store = usage;
    await poller.poll("usage-panel");
  };
}
