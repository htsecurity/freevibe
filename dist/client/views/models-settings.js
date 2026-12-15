/**
 * S7's settings pages (web spec §5.6): Ajustes › Modelos gains roles, strategy, plan de uso and the
 * catalog update under the routes; Ajustes › IA local is new. Both act on the target project (the open
 * one used last) and say which one, or that none is open. "Equipo de modelos" (spec 2026-12-11, off by
 * default) heads Modelos: saved through `PUT /settings` (`modelTeam`), every open project restarts with or
 * without its team, and the roles reload (with the team off every role names the one model).
 */
import { planeGet, planePut } from "../api.js";
import { byId } from "../dom.js";
import { checks } from "../envelope.js";
import { localized, onLangChange, t } from "../i18n.js";
import { rolesOf } from "./settings-data.js";
import { initAgent, loadAgent } from "./agent-view.js";
import { initCatalog } from "./catalog-view.js";
import { initLocal, loadLocal } from "./local-view.js";
import { initPlan } from "./plan-view.js";
import { initRoles, loadRoles } from "./roles-view.js";
import { targetProject, trackProjects } from "./target-project.js";
let shown;
function renderTarget() {
    const project = targetProject();
    const back = byId("model-home", HTMLAnchorElement);
    back.href = project ? "#/p/" + project.pid : "#/";
    back.dataset.i18n = project ? "toProject" : "startProject";
    back.textContent = t(project ? "toProject" : "startProject");
    byId("ms-target", HTMLElement).textContent = project !== undefined ? t("setForProject", { name: project.name }) : t("setNoProject");
}
const teamBox = () => byId("ms-team", HTMLInputElement);
function sayTeam(text, tone) {
    const node = byId("ms-team-note", HTMLElement);
    node.textContent = text;
    if (tone === undefined)
        delete node.dataset.tone;
    else
        node.dataset.tone = tone;
}
async function loadTeam() {
    const result = await planeGet("/app/api/roles", rolesOf);
    if (result.ok)
        teamBox().checked = result.data.modelTeam === true;
}
async function saveTeam() {
    const box = teamBox();
    const on = box.checked;
    box.disabled = true;
    const result = await planePut("/app/api/settings", { modelTeam: on }, checks.any);
    box.disabled = false;
    if (!result.ok) {
        box.checked = !on;
        return sayTeam(result.message !== undefined ? localized(result.message) : t("teamFailed"), "error");
    }
    byId("model-advanced", HTMLDetailsElement).open = on;
    sayTeam(t(on ? "teamOn" : "teamOff"));
    void loadRoles();
    void loadAgent();
}
/** Called for every settings page shown; loads Modelos and IA local when they are the page. */
export function showModelSettings(page) {
    shown = page;
    if (page === "modelos") {
        renderTarget();
        sayTeam("");
        void loadTeam();
        void loadRoles();
        void loadAgent();
    }
    if (page === "ia-local")
        void loadLocal();
}
export function initModelSettings() {
    teamBox().addEventListener("change", () => void saveTeam());
    initRoles();
    initAgent();
    initPlan(() => void loadRoles());
    initCatalog();
    initLocal();
    trackProjects(() => {
        renderTarget();
        // The loops card needs the target project, which may arrive after the page was shown (a reload).
        if (shown === "modelos")
            void loadAgent();
    });
    onLangChange(() => {
        if (shown === "modelos") {
            renderTarget();
            void loadRoles();
            void loadAgent();
        }
        if (shown === "ia-local")
            void loadLocal();
    });
}
