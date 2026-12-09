/**
 * The S8 parts of Ajustes (web spec §5.6): General's default mode, Privacidad, Agente and the settings
 * patch they save; each page loads its data when shown. Herramientas and Sistema live in tools-admin.ts
 * and system-admin.ts.
 */
import { hasAdmin } from "../admin-state.js";
import { el } from "../dom.js";
import { planeGet, planePut } from "../api.js";
import { adminChecks } from "../admin-checks.js";
import { localized, onLangChange, t } from "../i18n.js";
import { setNote } from "./confirm-flow.js";
import { initPrivacyLocal, renderPrivacyLocal } from "./privacy-local.js";
const STEP_CAP_MIN = 1;
const STEP_CAP_MAX = 200;
const PRIVACY_KEYS = { local: "privacyTagLocal", "no-training": "privacyNoTraining", "may-train": "privacyMayTrain", unknown: "privacyTagUnknown" };
const node = (id) => document.getElementById(id);
const input = (id) => document.getElementById(id);
let settings;
export function currentSettings() {
    return settings;
}
/** Saves a patch; `noteId` says Guardado / No se ha podido guardar there. */
export async function saveSettings(patch, noteId) {
    const result = await planePut("/app/api/settings", patch, adminChecks.settingsSaved);
    if (noteId !== undefined)
        setNote(node(noteId), result.ok ? t("saved") : (result.message !== undefined ? localized(result.message) : t("saveFailed")), result.ok ? undefined : "error");
    if (result.ok)
        settings = result.data;
    return result.ok;
}
export async function loadSettings() {
    const result = await planeGet("/app/api/settings", adminChecks.settings);
    settings = result.ok ? result.data : undefined;
    return settings;
}
/* General: default mode */
function renderMode() {
    const group = node("mode-group");
    group.hidden = settings === undefined;
    for (const button of group.querySelectorAll("[data-mode]"))
        button.setAttribute("aria-pressed", String(button.dataset.mode === settings?.mode));
}
/* Privacidad */
function privacyRow(row) {
    return el("li", { className: "row prov", dataset: { privacy: row.verdict } }, [
        el("div", { className: "prov-main" }, [
            el("div", { className: "prov-head" }, [
                el("h3", { className: "prov-name", text: row.name }),
                el("span", { className: "tag", dataset: { privacy: row.verdict }, text: t(PRIVACY_KEYS[row.verdict] ?? "privacyTagUnknown") }),
            ]),
            el("p", { className: "prov-desc", text: localized(row.note) }),
            row.optOutUrl !== undefined ? el("a", { href: row.optOutUrl, target: "_blank", rel: "noopener noreferrer", text: t("privacyOptOutLink") }) : null,
            row.policyUrl !== undefined ? el("a", { className: "prov-link", href: row.policyUrl, target: "_blank", rel: "noopener noreferrer", text: t("privacyPolicy") }) : null,
        ]),
    ]);
}
async function loadPrivacy() {
    const result = await planeGet("/app/api/privacy", adminChecks.privacy);
    const list = node("privacy-rows");
    if (!result.ok)
        return void list.replaceChildren();
    list.replaceChildren(...result.data.map(privacyRow));
    renderPrivacyLocal();
}
/* Agente */
async function renderAgent() {
    const shells = await planeGet("/app/api/settings/shells", adminChecks.shells);
    const select = node("agent-shell");
    const options = [{ path: "auto", label: t("agentShellAuto") }, ...(shells.ok ? shells.data : [])];
    select.replaceChildren(...options.map((option) => el("option", { value: option.path, text: option.path === "auto" ? option.label : `${option.label} (${option.path})` })));
    if (settings === undefined)
        return;
    select.value = settings.shell;
    input("agent-stepcap").value = settings.stepCap !== undefined ? String(settings.stepCap) : "";
    showStepCapError(false);
    input("agent-webshell").checked = settings.webShell;
    input("agent-advisor").checked = settings.autoAdvisor;
    input("agent-subtasks").checked = settings.autoSubtasks;
}
function initAgent() {
    const on = (id, patch) => node(id).addEventListener("change", () => {
        const body = patch();
        if (body !== undefined)
            void saveSettings(body, "agent-note");
    });
    on("agent-shell", () => ({ shell: node("agent-shell").value }));
    on("agent-webshell", () => ({ webShell: input("agent-webshell").checked }));
    on("agent-advisor", () => ({ autoAdvisor: input("agent-advisor").checked }));
    on("agent-subtasks", () => ({ autoSubtasks: input("agent-subtasks").checked }));
    on("agent-stepcap", () => {
        const value = Number(input("agent-stepcap").value);
        const valid = Number.isInteger(value) && value >= STEP_CAP_MIN && value <= STEP_CAP_MAX;
        // S8-R2-05: an out-of-range number is not saved, and the field says so instead of staying silent.
        showStepCapError(!valid);
        return valid ? { stepCap: value } : undefined;
    });
}
function showStepCapError(invalid) {
    node("stepcap-error").hidden = !invalid;
    if (!invalid)
        return input("agent-stepcap").removeAttribute("aria-invalid");
    input("agent-stepcap").setAttribute("aria-invalid", "true");
    setNote(node("agent-note"), undefined);
}
/** S8-R2-05: the shell list's "Automático" is built in script, so a language switch words it again. */
function retranslateShells() {
    const auto = node("agent-shell").querySelector('option[value="auto"]');
    if (auto !== null)
        auto.textContent = t("agentShellAuto");
}
/** Loads what `page` shows; called by showSettings. */
export function showAdminSettings(page) {
    if (page === "general")
        void loadSettings().then(renderMode);
    if (page === "privacidad")
        void loadPrivacy();
    if (page === "agente")
        void loadSettings().then(renderAgent);
}
export function initSettingsAdmin() {
    node("mode-group").addEventListener("click", (event) => {
        const button = event.target.closest("[data-mode]");
        if (button?.dataset.mode === undefined)
            return;
        void saveSettings({ mode: button.dataset.mode }, "mode-note").then(renderMode);
    });
    initAgent();
    initPrivacyLocal();
    onLangChange(() => {
        retranslateShells();
        if (hasAdmin() && !node("privacy-rows").closest("[hidden]"))
            void loadPrivacy();
    });
}
