/**
 * S7's settings pages (web spec §5.6): Ajustes › Modelos gains roles, strategy, plan de uso and the
 * catalog update under the routes; Ajustes › IA local is new. Both act on the target project (the open
 * one used last) and say which one, or that none is open.
 */
import { byId } from "../dom.js";
import { onLangChange, t } from "../i18n.js";
import type { SettingsPage } from "../route-parse.js";
import { initAgent, loadAgent } from "./agent-view.js";
import { initCatalog } from "./catalog-view.js";
import { initLocal, loadLocal } from "./local-view.js";
import { initPlan } from "./plan-view.js";
import { initRoles, loadRoles } from "./roles-view.js";
import { targetProject, trackProjects } from "./target-project.js";

let shown: SettingsPage | undefined;

function renderTarget(): void {
  const project = targetProject();
  byId("ms-target", HTMLElement).textContent = project !== undefined ? t("setForProject", { name: project.name }) : t("setNoProject");
}

/** Called for every settings page shown; loads Modelos and IA local when they are the page. */
export function showModelSettings(page: SettingsPage): void {
  shown = page;
  if (page === "modelos") {
    renderTarget();
    void loadRoles();
    void loadAgent();
  }
  if (page === "ia-local") void loadLocal();
}

export function initModelSettings(): void {
  initRoles();
  initAgent();
  initPlan(() => void loadRoles());
  initCatalog();
  initLocal();
  trackProjects(() => {
    renderTarget();
    // The loops card needs the target project, which may arrive after the page was shown (a reload).
    if (shown === "modelos") void loadAgent();
  });
  onLangChange(() => {
    if (shown === "modelos") {
      renderTarget();
      void loadRoles();
      void loadAgent();
    }
    if (shown === "ia-local") void loadLocal();
  });
}
