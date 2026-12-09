import { optOutFor } from "../../app/commands/privacy.js";
import { connectOrder, connectStatus, connectTier, RECOMMENDED_PROVIDER } from "../../app/views/connect-picker.js";
import { providerAvailability, providerEnvNames } from "../../gateway/targets.js";
import { isReady } from "../../providers/readiness.js";
const OTHER_USER_NOTE = {
    es: "Este servicio local pertenece a otro usuario del equipo; freevibe no le enviará nada como si fuera tuyo.",
    en: "This local service belongs to another user of this computer; freevibe will not treat it as yours.",
};
function isCustom(provider, runtime) {
    return runtime.config.customProviders.some((custom) => custom.id === provider.id);
}
function otherUser(provider, runtime) {
    return runtime.otherUserLocal?.has(provider.id) === true;
}
export function privacyVerdict(provider, runtime) {
    if (otherUser(provider, runtime))
        return "unknown";
    if (provider.kind === "local")
        return "local";
    switch (provider.privacy.trainsOnFreeTier) {
        case "no": return "no-training";
        case "yes":
        case "opt-out": return "may-train";
        case "unknown": return "unknown";
    }
}
function status(provider, runtime) {
    if (runtime.config.disabledProviders.includes(provider.id))
        return "disabled";
    if (otherUser(provider, runtime))
        return "local-off";
    if (provider.kind === "local")
        return isReady(provider, runtime) ? "local-running" : "local-off";
    switch (connectStatus(provider, runtime)) {
        case "ready": return "connected";
        case "keyless": return "keyless";
        default: return "no-key";
    }
}
function keySource(provider, runtime) {
    if (provider.keyEnv === undefined)
        return "none";
    return runtime.keys[provider.keyEnv]?.source ?? "none";
}
/** §9.3: keys.env holds a value of this provider (also when the environment sets the same variable). */
function keyInFile(provider, stored) {
    return providerEnvNames(provider).some((name) => stored.has(name));
}
function providerRow(provider, runtime, stored) {
    const optOut = optOutFor(provider);
    return {
        id: provider.id,
        name: provider.name,
        tier: connectTier(provider),
        kind: provider.kind,
        recommended: provider.id === RECOMMENDED_PROVIDER,
        custom: isCustom(provider, runtime),
        status: status(provider, runtime),
        keySource: keySource(provider, runtime),
        ...(keyInFile(provider, stored) ? { keyInFile: true } : {}),
        needsKey: provider.kind === "cloud" && provider.keyEnv !== undefined && !provider.keyOptional,
        ...(provider.keyEnv !== undefined ? { keyEnv: provider.keyEnv } : {}),
        extraFields: provider.extraEnv.map((extra) => ({ name: extra.name, label: extra.label, secret: extra.secret })),
        privacy: privacyVerdict(provider, runtime),
        ...(otherUser(provider, runtime) ? { otherUser: true } : {}),
        privacyNote: otherUser(provider, runtime) ? OTHER_USER_NOTE : provider.privacy.note,
        summary: provider.summary,
        urls: { keys: provider.urls.keys, docs: provider.urls.docs, signup: provider.urls.signup, ...(optOut !== undefined ? { privacy: optOut.url } : {}) },
    };
}
/** Catalog providers in the picker's order, then the user's custom APIs; `stored` = the names keys.env holds. */
export function providerRows(runtime, stored = new Set()) {
    const custom = runtime.catalog.providers.filter((provider) => isCustom(provider, runtime));
    const catalog = runtime.catalog.providers.filter((provider) => !isCustom(provider, runtime));
    return [...connectOrder(catalog), ...custom].map((provider) => providerRow(provider, runtime, stored));
}
/** /privacidad: the training verdict, note and opt-out page of every provider (P68). */
export function privacyRows(runtime) {
    return connectOrder(runtime.catalog.providers).map((provider) => {
        const optOut = optOutFor(provider);
        return {
            provider: provider.id,
            name: provider.name,
            verdict: privacyVerdict(provider, runtime),
            note: otherUser(provider, runtime) ? OTHER_USER_NOTE : provider.privacy.note,
            ...(optOut?.kind === "settings" ? { optOutUrl: optOut.url } : {}),
            ...(optOut !== undefined && optOut.kind !== "settings" ? { policyUrl: optOut.url } : {}),
            ready: providerAvailability(provider, runtime).available && isReady(provider, runtime),
        };
    });
}
