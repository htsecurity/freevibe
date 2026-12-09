/**
 * Builds the S8 services from `AdminOptions` with the real defaults (keys.env, app.json, config.json,
 * loadRuntime, /etc/shells) and the restart fan-out of web spec §1.7: clear the live catalog cache,
 * restart the live projects (S5's hook), then swap the standalone `/v1` context (`RunningGateway.reload`).
 */
import { readStoredKeys, removeStoredKey, setStoredKey } from "../lib/keys.js";
import { loadRuntime } from "../lib/runtime.js";
import { clearLiveCatalogCache } from "../providers/live-catalog.js";
import { removeProviderValues, saveProviderValues } from "../providers/onboard.js";
import type { RestartReason } from "../agent/service/session-lifecycle.js";
import type { AdminOptions, AdminServices, KeyStore } from "./admin.js";
import { createKeyAttempts } from "./key-attempts.js";
import { detectShells, fileSettingsStore } from "./ops/settings.js";
import { createWindowCounter } from "./rate-limit.js";
import { createTestRunner } from "./ops/provider-test.js";
import { createPreviewStore } from "./ops/previews.js";
import { createOpenRouterKeyPoll } from "./ops/openrouter-poll.js";

/** SC-22 / D19: key verifications per app session and minute. */
export const KEY_VERIFICATIONS_PER_MINUTE = 6;
const MINUTE_MS = 60_000;

export const fileKeyStore: KeyStore = {
  save: async (provider, values) => void (await saveProviderValues(provider, values)),
  remove: (provider) => removeProviderValues(provider),
  saveCustom: (env, value) => setStoredKey(env, value),
  removeCustom: async (env) => void (await removeStoredKey(env)),
  storedNames: async () => new Set(Object.keys(await readStoredKeys())),
};

export interface AdminHooks {
  readonly clock: () => number;
  readonly learnSecrets: (values: readonly string[]) => void;
  readonly redact: (text: string) => string;
}

export function createAdminServices(options: AdminOptions, hooks: AdminHooks): AdminServices {
  const runtime = options.runtime ?? (() => loadRuntime(options.owner !== undefined ? { owner: options.owner } : {}));
  const reload = async (reason: RestartReason = "providers"): Promise<"now" | "after-turn"> => {
    clearLiveCatalogCache();
    const when = options.restartProjects !== undefined ? await options.restartProjects(reason) : "now";
    const gateway = options.gateway?.();
    if (gateway !== undefined) gateway.reload(await runtime());
    return when;
  };
  return {
    options,
    runtime,
    keyStore: options.keyStore ?? fileKeyStore,
    settings: options.settings ?? fileSettingsStore,
    shells: options.shells ?? (() => detectShells()),
    learnSecrets: hooks.learnSecrets,
    redact: hooks.redact,
    verifications: createWindowCounter({ limit: KEY_VERIFICATIONS_PER_MINUTE, windowMs: MINUTE_MS }, hooks.clock),
    keyAttempts: createKeyAttempts(hooks.clock),
    tests: createTestRunner(),
    previews: createPreviewStore(hooks.clock),
    clock: hooks.clock,
    reload,
    pollOpenRouterKey: createOpenRouterKeyPoll(options.fetchImpl ?? fetch, hooks.clock),
  };
}
