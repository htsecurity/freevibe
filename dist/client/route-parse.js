/**
 * Hash routes (web spec §5.1). No paths ever appear in a URL. The dashboard's old hashes redirect to
 * their new homes so bookmarks keep working. `#/p/…` and `#/bienvenida` are reserved for later slices;
 * a route load never changes state (F14), this module only names the page. Pure.
 */
export const SETTINGS_PAGES = ["general", "modelos", "ia-local", "privacidad", "presupuesto", "sandbox", "agente", "herramientas", "sistema"];
/** The dashboard's hashes and where they live now (P102–P106). */
export const LEGACY_HASHES = {
    "#chat": "#/chat",
    "#comparar": "#/comparar",
    "#conectar": "#/ajustes/herramientas",
    "#proveedores": "#/proveedores",
    "#rutas": "#/ajustes/modelos",
};
const PID = /^[0-9a-f]{16}$/;
const SESSION_ID = /^[A-Za-z0-9_-]{1,128}$/;
const ARENA_RUN = /^\d{8}-\d{6}-[0-9a-f]{6}$/;
const ARENA_HISTORY = "historial";
function isSettingsPage(value) {
    return SETTINGS_PAGES.includes(value);
}
function decode(hash) {
    try {
        return decodeURIComponent(hash);
    }
    catch {
        return undefined;
    }
}
/** The route for `location.hash`. Anything unknown is the home page. */
export function parseHash(rawHash) {
    const hash = decode(rawHash);
    if (hash === undefined)
        return { route: { name: "home" }, redirect: "#/" };
    const legacy = LEGACY_HASHES[hash];
    if (legacy !== undefined)
        return { route: parseHash(legacy).route, redirect: legacy };
    const parts = hash.replace(/^#\/?/, "").split("/").filter((part) => part !== "");
    const [head, second, third, fourth] = parts;
    if (head === undefined)
        return { route: { name: "home" } };
    if ((head === "chat" || head === "comparar" || head === "entrar" || head === "proveedores" || head === "bienvenida" || head === "guardian" || head === "equipo" || head === "crear") && second === undefined)
        return { route: { name: head } };
    if ((head === "cuentas" || head === "uso") && third === undefined && (second === undefined || PID.test(second)))
        return { route: second ? { name: head, pid: second } : { name: head } };
    if (head === "arena" && second && ARENA_RUN.test(second) && third === "blind" && fourth === undefined)
        return { route: { name: "arena", runId: second, blind: true } };
    if (head === "arena" && third === undefined) {
        if (second === undefined)
            return { route: { name: "arena" } };
        if (/^FV-(?:00[1-9]|0[1-9]\d|1[01]\d|120)$/iu.test(second))
            return { route: { name: "arena", code: second.toUpperCase() } };
        if (second === ARENA_HISTORY)
            return { route: { name: "arena", history: true } };
        if (ARENA_RUN.test(second))
            return { route: { name: "arena", runId: second } };
        return { route: { name: "arena" }, redirect: "#/arena" };
    }
    if (head === "ajustes") {
        if (second !== undefined && isSettingsPage(second) && third === undefined)
            return { route: { name: "ajustes", page: second } };
        return { route: { name: "ajustes", page: "general" }, redirect: "#/ajustes/general" };
    }
    if (head === "p" && second !== undefined && PID.test(second)) {
        if (third === undefined)
            return { route: { name: "project", pid: second } };
        if (third === "s" && fourth !== undefined && SESSION_ID.test(fourth) && parts.length === 4)
            return { route: { name: "project", pid: second, sessionId: fourth } };
    }
    return { route: { name: "home" }, redirect: "#/" };
}
/** The launch code from a `#k=<code>` fragment (SC-1), or undefined. */
export function launchCode(rawHash) {
    const match = /^#k=([A-Za-z0-9_-]{43})$/.exec(rawHash);
    return match?.[1];
}
export function routeHash(route) {
    switch (route.name) {
        case "home":
            return "#/";
        case "ajustes":
            return `#/ajustes/${route.page}`;
        case "arena":
            if (route.code)
                return "#/arena/" + route.code;
            return route.runId !== undefined ? "#/arena/" + route.runId + (route.blind ? "/blind" : "") : route.history === true ? `#/arena/${ARENA_HISTORY}` : "#/arena";
        case "uso":
        case "cuentas":
            return "#/" + route.name + (route.pid ? "/" + route.pid : "");
        case "project":
            return route.sessionId === undefined ? `#/p/${route.pid}` : `#/p/${route.pid}/s/${route.sessionId}`;
        default:
            return `#/${route.name}`;
    }
}
/** `freevibe web --lang es|en` adds `lang=` to the address it opens or prints (src/web/launch/urls.ts). */
const LAUNCH_LANG_QUERY = "lang";
/** The per-launch query every URL `freevibe web` opens carries (`?l=<nonce>`). */
const LAUNCH_NONCE_QUERY = "l";
/** The launch language in `location.search`: exactly one `lang=es` or `lang=en`, else none. */
export function launchLangOf(search) {
    const values = new URLSearchParams(search).getAll(LAUNCH_LANG_QUERY);
    const [value] = values;
    return values.length === 1 && (value === "es" || value === "en") ? value : undefined;
}
/**
 * What a page load does with this tab's launch language: `set` it from `lang=`, `clear` it on a launch
 * without one (`?l=` alone: a plain `freevibe web`), or `keep` it (a reload, a bookmark).
 */
export function launchQueryLang(search) {
    const lang = launchLangOf(search);
    if (lang !== undefined)
        return { kind: "set", lang };
    return new URLSearchParams(search).has(LAUNCH_NONCE_QUERY) ? { kind: "clear" } : { kind: "keep" };
}
