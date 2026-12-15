const isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const str = (value) => (typeof value === "string" ? value : "");
const num = (value) => (typeof value === "number" && Number.isFinite(value) ? value : 0);
const list = (value) => (Array.isArray(value) ? value : []);
const text = (value) => (isRecord(value) ? { es: str(value.es), en: str(value.en) } : {});
function bench(value) {
    if (!isRecord(value) || (value.scope !== "provider" && value.scope !== "model"))
        return [];
    return [{ scope: value.scope, ...(typeof value.model === "string" ? { model: value.model } : {}), remainingMs: num(value.remainingMs) }];
}
function provider(value) {
    if (!isRecord(value) || typeof value.id !== "string")
        return [];
    return [{
            id: value.id,
            name: str(value.name) || value.id,
            kind: value.kind === "local" ? "local" : "cloud",
            available: value.available === true,
            ...(typeof value.reason === "string" ? { reason: value.reason } : {}),
            ...(typeof value.keySource === "string" ? { keySource: value.keySource } : {}),
            summary: text(value.summary),
            signupUrl: str(value.signupUrl),
            benched: list(value.benched).flatMap(bench),
        }];
}
function route(value) {
    if (!isRecord(value) || typeof value.alias !== "string")
        return [];
    const candidates = list(value.candidates).flatMap((item) => isRecord(item) ? [{ provider: str(item.provider), model: str(item.model), ready: item.ready === true, remainingMs: num(item.remainingMs) }] : []);
    return [{ alias: value.alias, description: text(value.description), candidates }];
}
/** The status, or undefined when `value` is not one. */
export function parseStatus(value) {
    if (!isRecord(value) || value.name !== "freevibe")
        return undefined;
    return {
        version: str(value.version),
        baseUrl: str(value.baseUrl),
        catalogVerifiedAt: str(value.catalogVerifiedAt),
        providers: list(value.providers).flatMap(provider),
        routes: list(value.routes).flatMap(route),
        usageToday: list(value.usageToday).flatMap((row) => (isRecord(row) ? [{ provider: str(row.provider), requests: num(row.requests) }] : [])),
        models: list(value.models).filter((id) => typeof id === "string"),
        ...(Array.isArray(value.imageModels) ? { imageModels: value.imageModels.filter((id) => typeof id === "string" && id.length <= 256) } : {}),
    };
}
export function providerState(item) {
    if (!item.available) {
        if (item.reason === "disabled")
            return "off";
        if (item.reason === "missing_setting")
            return "setting";
        return "nokey";
    }
    return item.benched.some((entry) => entry.scope === "provider" && entry.remainingMs > 0) ? "resting" : "ready";
}
/** Absolute time (ms since the epoch) when a cooldown ends, rounded so polls don't churn the DOM. */
export function untilOf(fetchedAt, remainingMs) {
    if (!remainingMs || remainingMs <= 0)
        return 0;
    return Math.round((fetchedAt + remainingMs) / 1000) * 1000;
}
const providerWait = (item) => Math.max(0, ...item.benched.filter((entry) => entry.scope === "provider").map((entry) => entry.remainingMs));
export function noticeData(status, gateway, authFailed, fetchedAt) {
    if (gateway === "down")
        return { tone: "error", title: "nTitleDown", body: "nBodyDown" };
    if (authFailed)
        return { tone: "error", title: "nTitleAuth", body: "nBodyAuth" };
    if (!status)
        return null;
    const states = status.providers.map(providerState);
    if (!states.some((item) => item === "ready" || item === "resting"))
        return { tone: "info", title: "nTitleSetup", body: "nBodySetup", link: true };
    if (states.includes("ready"))
        return null;
    const waits = status.providers.flatMap((item) => item.benched.filter((entry) => entry.scope === "provider").map((entry) => entry.remainingMs));
    return { tone: "rest", title: "nTitleResting", body: "nBodyResting", until: untilOf(fetchedAt, Math.min(...waits)), link: true };
}
export function providerRows(status, fetchedAt) {
    const totals = new Map();
    for (const row of status.usageToday)
        totals.set(row.provider, (totals.get(row.provider) ?? 0) + row.requests);
    return status.providers.map((item) => ({
        id: item.id,
        name: item.name,
        kind: item.kind,
        // S8-R1-12: a local provider the router cannot use yet (no local model) needs a setting, as the count says.
        state: providerState(item) === "ready" && !routable(item, status) ? "setting" : providerState(item),
        summary: item.summary,
        signupUrl: item.signupUrl,
        keyless: item.kind === "cloud" && item.available && !item.keySource,
        requests: totals.get(item.id) ?? 0,
        providerUntil: untilOf(fetchedAt, providerWait(item)),
        models: item.benched.filter((entry) => entry.scope === "model").map((entry) => ({ model: entry.model ?? "", until: untilOf(fetchedAt, entry.remainingMs) })),
    }));
}
export function routeViews(status, fetchedAt) {
    const providers = new Map(status.providers.map((item) => [item.id, item]));
    return status.routes.map((entry) => {
        let nextTaken = false;
        const hops = entry.candidates.map((candidate, index) => {
            const owner = providers.get(candidate.provider);
            const until = Math.max(untilOf(fetchedAt, candidate.remainingMs), owner ? untilOf(fetchedAt, providerWait(owner)) : 0);
            let state;
            if (candidate.model === "@local")
                state = "nolocal";
            else if (!candidate.ready)
                state = "off";
            else if (until > fetchedAt)
                state = "resting";
            else if (!nextTaken) {
                state = "next";
                nextTaken = true;
            }
            else
                state = "ready";
            return { n: index + 1, name: owner ? owner.name : candidate.provider, model: candidate.model, state, until };
        });
        return { alias: entry.alias, description: entry.description, hops };
    });
}
/** The fallback route names, before the first status arrives. */
export const FALLBACK_ALIASES = [
    { alias: "freevibe/coder", description: { en: "The best free coding models, tried in order.", es: "Los mejores modelos gratis para programar, por orden." } },
    { alias: "freevibe/fast", description: { en: "Quick answers for small edits and chat.", es: "Respuestas rápidas para cambios pequeños y chat." } },
    { alias: "freevibe/reasoning", description: { en: "Slower models that think step by step.", es: "Modelos más lentos que razonan paso a paso." } },
    { alias: "freevibe/local", description: { en: "A model running on your own computer.", es: "Un modelo que corre en tu propio ordenador." } },
];
export function modelOptions(status) {
    const ids = status ? status.models : FALLBACK_ALIASES.map((item) => item.alias);
    const aliasSet = new Set(status ? status.routes.map((entry) => entry.alias) : FALLBACK_ALIASES.map((item) => item.alias));
    return { aliases: ids.filter((id) => aliasSet.has(id)), direct: ids.filter((id) => !aliasSet.has(id)) };
}
export function preferredDefault(all) {
    return all.includes("freevibe/coder") ? "freevibe/coder" : all[0] ?? "";
}
/**
 * S8-R1-12: whether the router can use a provider now. A local provider listed in routes needs one usable
 * hop (a local model chosen); one in no route (a custom local API) goes by its availability.
 */
function routable(item, status) {
    if (item.kind !== "local")
        return true;
    const hops = status.routes.flatMap((route) => route.candidates).filter((candidate) => candidate.provider === item.id);
    return hops.length === 0 || hops.some((candidate) => candidate.ready);
}
/** The one "N of M ready" every page shows (sidebar, Proveedores, Bienvenida, Sistema). */
export function readyCount(status) {
    const ready = status.providers.filter((item) => providerState(item) === "ready" && routable(item, status)).length;
    return { ready, total: status.providers.length };
}
