import { loadCatalog } from "../catalog/load.js";
import { allProviderEnvNames } from "../gateway/targets.js";
import { loadConfig } from "./config.js";
import { resolveKeys } from "./keys.js";
/** Catalog + config + the keys for every provider in the catalog (env vars win over the file). */
export async function loadRuntime() {
    const [catalog, config] = await Promise.all([loadCatalog(), loadConfig()]);
    const keys = await resolveKeys(allProviderEnvNames(catalog));
    return { catalog, config, keys };
}
