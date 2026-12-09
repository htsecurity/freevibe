import { allProviderEnvNames } from "../gateway/targets.js";
const MAX_ID = 32;
export function customProviderId(name) {
    return name.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, MAX_ID) || "custom-api";
}
export function customProviderKeyEnv(id) {
    return `${id.replace(/[^a-z0-9]+/gi, "_").toUpperCase()}_API_KEY`;
}
export const CUSTOM_NAME_MESSAGES = {
    catalog: { es: "Ese nombre ya lo usa otro proveedor. Elige otro.", en: "Another provider already uses that name. Pick another one." },
    custom: {
        es: "Ese nombre choca con tu API personalizada «{p}». Elige otro nombre o quita esa API primero.",
        en: "That name clashes with your custom API “{p}”. Pick another name or remove that API first.",
    },
};
/** Why `name` cannot be saved (with a key or without), as a message in both languages; undefined when it can. */
export function customNameClash(name, withKey, context) {
    const id = customProviderId(name);
    const keyEnv = customProviderKeyEnv(id);
    if (context.catalogIds.has(id) || (withKey && context.catalogEnv.has(keyEnv)))
        return CUSTOM_NAME_MESSAGES.catalog;
    const other = context.customs.find((custom) => custom.name !== name && (custom.id === id || (withKey && custom.keyEnv === keyEnv)));
    if (other === undefined)
        return undefined;
    const { es, en } = CUSTOM_NAME_MESSAGES.custom;
    return { es: es.replace("{p}", other.name), en: en.replace("{p}", other.name) };
}
/** The context from a runtime whose catalog already holds the custom APIs (`mergeCustomProviders`). */
export function customNameContext(catalog, customs) {
    const customIds = new Set(customs.map((custom) => custom.id));
    const providers = catalog.providers.filter((provider) => !customIds.has(provider.id));
    return {
        catalogIds: new Set(providers.map((provider) => provider.id)),
        catalogEnv: new Set(allProviderEnvNames({ ...catalog, providers })),
        customs,
    };
}
