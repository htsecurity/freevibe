/** The panel each `ui-open` id opens (command ids from parity.ts; "palette" is a bare `/`). */
const PANELS = {
    palette: "commands", "/ayuda": "commands", "/reanudar": "sessions", "/diff": "changes", "/permisos": "grants",
    "/pensamiento": "thoughts", "/salida": "output", "/contexto": "context", "/deshacer": "undo",
};
/**
 * Ids that move the page instead of opening a panel: S6's own, and (joined, J2) the S7 and S8 pages a typed
 * command names, as WEB_PARITY lists them (Herramientas, Privacidad, Sistema, Bienvenida, Agente, IA local,
 * Modelos). The composer's own controls (/modelo, /esfuerzo, /goal, /maxcost, /plan-uso, /sandbox) are not pages.
 */
const ROUTES = {
    "/ajustes": "#/ajustes/general", "/apis": "#/proveedores", "/claves": "#/proveedores",
    "/herramientas": "#/ajustes/herramientas", "/configurar": "#/ajustes/herramientas", "/ide": "#/ajustes/herramientas",
    "/privacidad": "#/ajustes/privacidad", "/uso": "#/ajustes/sistema", "/doctor": "#/ajustes/sistema", "/setup": "#/bienvenida",
    "/advisor": "#/ajustes/agente", "/subtareas": "#/ajustes/agente", "/local": "#/ajustes/ia-local", "/pensar": "#/ajustes/ia-local",
    "/roles": "#/ajustes/modelos",
};
/** How long after this tab sent a `/command` a `ui-open` without a command id still opens a panel here. */
export const UI_OPEN_FOLLOW_MS = 15_000;
/**
 * Whether this tab follows `open` (S6-R1-09): it names the `/command` it answers, so the tab that sent that
 * command follows it however long it waited in the queue, and no other tab does; a frame without a name
 * keeps the old rule (this tab sent a `/command` within UI_OPEN_FOLLOW_MS).
 */
export function followsUiOpen(open, sentIds, lastSlashAt, now) {
    if (open.clientMsgId !== undefined)
        return sentIds.includes(open.clientMsgId);
    return lastSlashAt !== undefined && now - lastSlashAt <= UI_OPEN_FOLLOW_MS;
}
export function uiOpenTarget(open) {
    const panel = PANELS[open.panel];
    if (panel !== undefined)
        return { kind: "panel", panel, ...(open.arg !== undefined ? { arg: open.arg } : {}) };
    const hash = ROUTES[open.panel];
    if (hash !== undefined)
        return { kind: "route", hash };
    if (open.panel === "/modo")
        return { kind: "mode-menu" };
    if (open.panel === "/estadisticas")
        return { kind: "stats-empty" };
    if (open.panel === "/salir")
        return { kind: "close" };
    if (open.panel === "/sandbox")
        return { kind: "sandbox" };
    if (open.panel === "/idioma") {
        const value = open.arg?.trim().toLowerCase();
        return { kind: "lang", ...(value === "es" || value === "en" ? { lang: value } : {}) };
    }
    return { kind: "not-yet", command: open.panel };
}
