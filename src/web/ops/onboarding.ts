/**
 * Onboarding (web spec §5.7): the facts the first-run screens choose from, read from the runtime and a
 * short Ollama probe. Language first when `config.lang` was never saved; then the keyless provider, the
 * OpenRouter key, or local AI. Projects are S5's: `recentProjects` stays empty until the hub joins (JOIN).
 */
import { totalmem } from "node:os";
import type { Provider } from "../../catalog/schema.js";
import type { Runtime } from "../../lib/runtime.js";
import { catalogEntryFor, isOllamaBaseUrl, recommendLocalModel, type OllamaStatus } from "../../providers/ollama.js";
import { hasKey, readyProviders } from "../../providers/readiness.js";
import type { KeylessOffer, OnboardingState } from "../protocol-admin.js";

const OPENROUTER = "openrouter";
const TOOL_CALLING = new Set(["good", "ok"]);

/** Ready only on the anonymous allowance: a cloud provider whose key is optional and not saved. */
const onKeylessAllowance = (provider: Provider, runtime: Runtime): boolean => provider.kind === "cloud" && provider.keyOptional && !hasKey(provider, runtime);

/**
 * The TUI's first-run rule and trust-card facts (app/main.ts): the first ready cloud provider that needs no
 * key, its keyless requests-per-hour limit, and whether the network shares it (an `ip`-scoped quota).
 */
function keylessOffer(runtime: Runtime): KeylessOffer | undefined {
  const provider = readyProviders(runtime).find((item) => onKeylessAllowance(item, runtime));
  if (provider === undefined) return undefined;
  const hour = provider.quotas.find((quota) => quota.unit === "requests" && quota.window === "hour" && quota.keyState !== "with-key");
  return {
    provider: provider.id,
    name: provider.name,
    ...(hour !== undefined ? { hourly: hour.limit } : {}),
    shared: hour?.scope === "ip",
    mayTrain: provider.privacy.trainsOnFreeTier !== "no",
  };
}

function ollamaOtherUser(runtime: Runtime): boolean {
  return runtime.catalog.providers.some((provider: Provider) => provider.kind === "local" && isOllamaBaseUrl(provider.baseUrl) && runtime.otherUserLocal?.has(provider.id) === true);
}

export function onboardingState(runtime: Runtime, ollama: OllamaStatus, onboarded: boolean, memory = totalmem()): OnboardingState {
  const openrouter = runtime.catalog.providers.find((provider) => provider.id === OPENROUTER);
  const keyless = keylessOffer(runtime);
  const models = ollama.running ? ollama.models : [];
  const recommended = recommendLocalModel(runtime.catalog.localModels, memory);
  const ready = readyProviders(runtime);
  return {
    needsLanguage: runtime.config.lang === undefined,
    onboarded,
    providersReady: ready.length,
    keysReady: ready.filter((provider) => !onKeylessAllowance(provider, runtime)).length,
    ...(keyless !== undefined ? { keyless } : {}),
    openrouter: {
      connected: openrouter?.keyEnv !== undefined && runtime.keys[openrouter.keyEnv] !== undefined,
      keysUrl: openrouter?.urls.keys ?? "https://openrouter.ai/settings/keys",
    },
    ollama: {
      running: ollama.running,
      otherUser: ollamaOtherUser(runtime),
      toolModels: models.filter((model) => TOOL_CALLING.has(catalogEntryFor(model.name, runtime.catalog.localModels)?.toolCalling ?? "unknown")).map((model) => model.name),
      ...(recommended !== undefined ? { recommended: recommended.id } : {}),
    },
    recentProjects: [],
  };
}
