import { loadCatalog } from "../catalog/load.js";
import type { Catalog } from "../catalog/schema.js";
import { allProviderEnvNames, type TargetContext } from "../gateway/targets.js";
import { loadConfig, type UserConfig } from "./config.js";
import { resolveKeys, type ResolvedKey } from "./keys.js";

export interface Runtime extends TargetContext {
  catalog: Catalog;
  config: UserConfig;
  keys: Readonly<Record<string, ResolvedKey>>;
}

/** Catalog + config + the keys for every provider in the catalog (env vars win over the file). */
export async function loadRuntime(): Promise<Runtime> {
  const [catalog, config] = await Promise.all([loadCatalog(), loadConfig()]);
  const keys = await resolveKeys(allProviderEnvNames(catalog));
  return { catalog, config, keys };
}
