/**
 * Ajustes (§5.6). General (language, default mode), Modelos (the old Rutas), Herramientas (connection,
 * configure and IDE), Sistema (session, key rotation, status, usage, diagnostics, log, shutdown), and S8's
 * Privacidad and Agente; IA local, Presupuesto and Sandbox come with their slices.
 */
import { byId } from "../dom.js";
import { hasAppSession, logout } from "../api.js";
import { appOrigin, forgetGatewayToken } from "../gateway.js";
import { onLangChange, onLangSaved, t } from "../i18n.js";
import { refreshStatus } from "../status.js";
import { hideKey, loadConnection } from "./connect.js";
import { initRotate, renderRotate } from "./token-rotate.js";
import { whenAdmin } from "../admin-state.js";
import { initModelSettings, showModelSettings } from "./models-settings.js";
import { initSettingsAdmin, showAdminSettings } from "./settings-admin.js";
import { initSystemAdmin, showSystemAdmin } from "./system-admin.js";
import { initToolsAdmin, showToolsAdmin } from "./tools-admin.js";
export const BUILT_SETTINGS = ["general", "modelos", "herramientas", "sistema", "privacidad", "agente", "ia-local"];
export function isBuiltSettings(page) {
    return BUILT_SETTINGS.includes(page);
}
function renderSystem() {
    const signedIn = hasAppSession();
    const note = byId("session-note", HTMLElement);
    note.dataset.i18n = signedIn ? "sessionNote" : "sessionNone";
    note.textContent = t(signedIn ? "sessionNote" : "sessionNone");
    byId("logout", HTMLButtonElement).hidden = !signedIn;
    byId("about-origin", HTMLElement).textContent = appOrigin() ?? window.location.origin;
    renderRotate();
}
/** Shows `page` and returns its heading, for focus. */
export function showSettings(page) {
    if (page !== "general" && page !== "modelos")
        byId("settings-more", HTMLDetailsElement).open = true;
    for (const link of document.querySelectorAll("[data-settings-link]")) {
        if (link.dataset.settingsLink === page)
            link.setAttribute("aria-current", "page");
        else
            link.removeAttribute("aria-current");
    }
    let heading = null;
    for (const pane of document.querySelectorAll("[data-settings]")) {
        pane.hidden = pane.dataset.settings !== page;
        if (!pane.hidden)
            heading = pane.querySelector("h2");
    }
    if (page === "herramientas")
        void loadConnection();
    else
        hideKey();
    if (page === "general")
        renderLangNote();
    if (page === "sistema")
        renderSystem();
    showModelSettings(page);
    void whenAdmin().then((available) => {
        if (!available)
            return;
        if (page === "herramientas")
            showToolsAdmin();
        if (page === "sistema")
            showSystemAdmin();
        showAdminSettings(page);
    });
    return heading;
}
async function signOut() {
    const button = byId("logout", HTMLButtonElement);
    button.disabled = true;
    await logout();
    button.disabled = false;
    forgetGatewayToken();
    const note = byId("logout-note", HTMLElement);
    note.dataset.i18n = "loggedOut";
    note.textContent = t("loggedOut");
    note.hidden = false;
    renderSystem();
    void refreshStatus();
}
/** S4-R3-06: the switch reaches the terminal only with an app session; without one it is this browser's. */
function renderLangNote() {
    const note = byId("lang-note", HTMLElement);
    const key = hasAppSession() ? "langNote" : "langNoteLocal";
    note.dataset.i18n = key;
    note.textContent = t(key);
}
/**
 * S4-R2-05, S4-R3-06: say when the terminal did not follow a switch, where it was pressed: under the
 * switch in Ajustes › General, and under the sidebar switch on every other page.
 */
function renderLangSaved(saved) {
    const note = byId("lang-save-note", HTMLElement);
    note.hidden = saved;
    if (!saved)
        note.textContent = t("langSaveFailed");
    const generalShown = document.querySelector('[data-settings="general"]:not([hidden])')?.closest("[hidden]") === null;
    const footNote = byId("lang-foot-note", HTMLElement);
    footNote.hidden = saved || generalShown;
    if (!footNote.hidden)
        footNote.textContent = t("langSaveFailed");
}
export function initSettings() {
    byId("logout", HTMLButtonElement).addEventListener("click", () => void signOut());
    initRotate();
    initSettingsAdmin();
    initToolsAdmin();
    initSystemAdmin();
    initModelSettings();
    onLangChange(renderSystem);
    onLangSaved(renderLangSaved);
}
