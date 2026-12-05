import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { pinToBundled } from "./pin.js";
import { catalogSchema } from "./schema.js";
import { freevibePaths } from "../lib/paths.js";
import { exists } from "../lib/fsx.js";
export const CATALOG_FILES = [
    "meta.json",
    "providers.json",
    "routes.json",
    "tools.json",
    "services.json",
    "local-models.json",
];
/** The catalog folder shipped with the package (works from src/ in tests and dist/ when installed). */
export function bundledCatalogDir() {
    const here = dirname(fileURLToPath(import.meta.url));
    return join(here, "..", "..", "catalog");
}
async function readJson(path) {
    return JSON.parse(await readFile(path, "utf8"));
}
/** Reads the six catalog files from `dir`, validates them and checks cross references. */
export async function loadCatalogFrom(dir) {
    const [meta, providers, routes, tools, services, localModels] = await Promise.all(CATALOG_FILES.map((file) => readJson(join(dir, file))));
    const metaObject = typeof meta === "object" && meta !== null ? meta : {};
    const catalog = catalogSchema.parse({ ...metaObject, providers, routes, tools, services, localModels });
    assertConsistent(catalog);
    return catalog;
}
export function assertConsistent(catalog) {
    const problems = [];
    const providerIds = new Set();
    for (const provider of catalog.providers) {
        if (providerIds.has(provider.id))
            problems.push(`duplicate provider id ${provider.id}`);
        providerIds.add(provider.id);
        if (provider.kind === "cloud" && !provider.keyEnv && !provider.keyOptional) {
            problems.push(`cloud provider ${provider.id} has no keyEnv`);
        }
    }
    const aliases = new Set();
    for (const route of catalog.routes) {
        if (aliases.has(route.alias))
            problems.push(`duplicate route ${route.alias}`);
        aliases.add(route.alias);
        for (const candidate of route.candidates) {
            if (!providerIds.has(candidate.provider)) {
                problems.push(`route ${route.alias} uses unknown provider ${candidate.provider}`);
            }
        }
    }
    for (const list of [catalog.tools, catalog.services, catalog.localModels]) {
        const ids = new Set();
        for (const item of list) {
            if (ids.has(item.id))
                problems.push(`duplicate id ${item.id}`);
            ids.add(item.id);
        }
    }
    if (problems.length > 0)
        throw new Error(`Invalid catalog: ${problems.join("; ")}`);
}
/**
 * Loads the user's updated catalog (from `freevibe update`) when it exists, is valid and is
 * not older than the bundled one, otherwise the bundled one. A broken download never breaks
 * the tool, and an update never changes where a bundled provider's requests and keys go.
 */
export async function loadCatalog() {
    const bundled = await loadCatalogFrom(bundledCatalogDir());
    const override = freevibePaths().catalogOverride;
    if (!(await exists(join(override, "meta.json"))))
        return bundled;
    const updated = await loadCatalogFrom(override).catch(() => undefined);
    if (!updated || updated.verifiedAt < bundled.verifiedAt)
        return bundled;
    return pinToBundled(updated, bundled);
}
