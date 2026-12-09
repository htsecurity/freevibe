import { loadCatalog } from "../catalog/load.js";
import { providerSchema, type Catalog, type Provider } from "../catalog/schema.js";
import { allProviderEnvNames, type TargetContext } from "../gateway/targets.js";
import { loadConfig, type CustomProviderConfig, type UserConfig } from "./config.js";
import { resolveKeys, type ResolvedKey } from "./keys.js";
import { loopbackHost, viaLoopbackIp } from "./loopback.js";
import type { OwnerCheck } from "./loopback-owner.js";
import { otherUserLocalProviders } from "../providers/local-owner.js";

export interface Runtime extends TargetContext {
  catalog: Catalog;
  config: UserConfig;
  keys: Readonly<Record<string, ResolvedKey>>;
}

/** D23 at runtime: a `local` entry must point at loopback, whatever an old config.json says. */
function isAllowedCustom(custom: CustomProviderConfig): boolean {
  return custom.tier !== "local" || loopbackHost(custom.baseUrl) !== undefined;
}

export function toCatalogProvider(stored: CustomProviderConfig, rank: number): Provider {
  if (!isAllowedCustom(stored)) throw new Error(`Custom provider ${stored.id}: a local provider needs a 127.0.0.1, ::1 or localhost URL.`);
  // A localhost URL is connected through 127.0.0.1 only (F6, F9).
  const custom = { ...stored, baseUrl: viaLoopbackIp(stored.baseUrl) };
  return providerSchema.parse({
    id: custom.id,
    name: custom.name,
    kind: custom.tier === "local" ? "local" : "cloud",
    protocol: custom.protocol,
    tier: custom.tier,
    billing: custom.tier === "free" || custom.tier === "local" ? "never" : "possible",
    baseUrl: custom.baseUrl,
    ...(custom.keyEnv ? { keyEnv: custom.keyEnv } : { keyOptional: true }),
    urls: {
      signup: custom.baseUrl.startsWith("https://") ? custom.baseUrl : "https://openrouter.ai",
      keys: custom.baseUrl.startsWith("https://") ? custom.baseUrl : "https://openrouter.ai",
      docs: custom.baseUrl.startsWith("https://") ? custom.baseUrl : "https://openrouter.ai",
    },
    rateLimitScope: "provider",
    models: custom.models.map((m) => ({
      id: m.id,
      ...(m.label ? { label: m.label } : {}),
      tags: m.tags,
    })),
    quotas: [],
    liveUsage: {},
    summary: {
      en: `Custom ${custom.protocol} API endpoint (${custom.baseUrl}).`,
      es: `API personalizada compatible con ${custom.protocol} (${custom.baseUrl}).`,
    },
    limits: {
      en: "Configured by user.",
      es: "Configurada por el usuario.",
    },
    requiresCard: "unknown",
    requiresPhone: "unknown",
    privacy: {
      trainsOnFreeTier: "unknown",
      note: {
        en: "Depends on the custom API provider.",
        es: "Depende del proveedor de la API personalizada.",
      },
    },
    rank,
    sources: ["https://openrouter.ai"],
    verifiedAt: "2026-12-06",
    confidence: "medium",
  });
}

export function mergeCustomProviders(catalog: Catalog, config: UserConfig): Catalog {
  if (!config.customProviders.length) return catalog;
  const existing = new Set(catalog.providers.map((p) => p.id));
  const extras = config.customProviders
    .filter((custom) => !existing.has(custom.id) && isAllowedCustom(custom))
    .map((custom, idx) => toCatalogProvider(custom, 50 + idx));
  if (extras.length === 0) return catalog;
  return { ...catalog, providers: [...catalog.providers, ...extras] };
}

export interface LoadRuntimeOptions {
  /** SC-24: who owns a loopback listener (tests inject it). */
  readonly owner?: OwnerCheck;
}

/**
 * Catalog + config + the keys for every provider in the catalog (env vars win over the file), plus the
 * local providers another user of this computer serves (SC-24), checked on every load (gateway start and
 * restart); the embedded gateway checks again whenever a session opens (recheckLocalOwners).
 */
export async function loadRuntime(options: LoadRuntimeOptions = {}): Promise<Runtime> {
  const [baseCatalog, config] = await Promise.all([loadCatalog(), loadConfig()]);
  const catalog = mergeCustomProviders(baseCatalog, config);
  const [keys, otherUserLocal] = await Promise.all([resolveKeys(allProviderEnvNames(catalog)), otherUserLocalProviders(catalog, options.owner)]);
  return { catalog, config, keys, ...(otherUserLocal.size > 0 ? { otherUserLocal } : {}) };
}
