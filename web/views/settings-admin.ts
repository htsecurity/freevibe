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
import type { MessageKey } from "../i18n-strings.js";
import type { PrivacyRowWire, SettingsView } from "../../src/web/protocol-admin.js";
import { setNote } from "./confirm-flow.js";
import { initPrivacyLocal, renderPrivacyLocal } from "./privacy-local.js";

const STEP_CAP_MIN = 1;
const STEP_CAP_MAX = 200;
const PRIVACY_KEYS: Readonly<Record<string, MessageKey>> = { local: "privacyTagLocal", "no-training": "privacyNoTraining", "may-train": "privacyMayTrain", unknown: "privacyTagUnknown" };
const node = (id: string): HTMLElement => document.getElementById(id) as HTMLElement;
const input = (id: string): HTMLInputElement => document.getElementById(id) as HTMLInputElement;

let settings: SettingsView | undefined;

export function currentSettings(): SettingsView | undefined {
  return settings;
}

/** Saves a patch; `noteId` says Guardado / No se ha podido guardar there. */
export async function saveSettings(patch: Readonly<Record<string, unknown>>, noteId?: string): Promise<boolean> {
  const result = await planePut("/app/api/settings", patch, adminChecks.settingsSaved);
  if (noteId !== undefined) setNote(node(noteId), result.ok ? t("saved") : (result.message !== undefined ? localized(result.message) : t("saveFailed")), result.ok ? undefined : "error");
  if (result.ok) settings = result.data;
  return result.ok;
}

export async function loadSettings(): Promise<SettingsView | undefined> {
  const result = await planeGet("/app/api/settings", adminChecks.settings);
  settings = result.ok ? result.data : undefined;
  return settings;
}

/* General: default mode */

function renderMode(): void {
  const group = node("mode-group");
  group.hidden = settings === undefined;
  for (const button of group.querySelectorAll<HTMLButtonElement>("[data-mode]")) button.setAttribute("aria-pressed", String(button.dataset.mode === settings?.mode));
}

/* Privacidad */

function privacyRow(row: PrivacyRowWire): HTMLElement {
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

async function loadPrivacy(): Promise<void> {
  const result = await planeGet("/app/api/privacy", adminChecks.privacy);
  const list = node("privacy-rows");
  if (!result.ok) return void list.replaceChildren();
  list.replaceChildren(...result.data.map(privacyRow));
  renderPrivacyLocal();
}

/* Agente */

async function renderAgent(): Promise<void> {
  const shells = await planeGet("/app/api/settings/shells", adminChecks.shells);
  const select = node("agent-shell") as HTMLSelectElement;
  const options = [{ path: "auto", label: t("agentShellAuto") }, ...(shells.ok ? shells.data : [])];
  select.replaceChildren(...options.map((option) => el("option", { value: option.path, text: option.path === "auto" ? option.label : `${option.label} (${option.path})` })));
  if (settings === undefined) return;
  select.value = settings.shell;
  input("agent-stepcap").value = settings.stepCap !== undefined ? String(settings.stepCap) : "";
  showStepCapError(false);
  input("agent-webshell").checked = settings.webShell;
  input("agent-advisor").checked = settings.autoAdvisor;
  input("agent-subtasks").checked = settings.autoSubtasks;
}

function initAgent(): void {
  const on = (id: string, patch: () => Record<string, unknown> | undefined): void =>
    node(id).addEventListener("change", () => {
      const body = patch();
      if (body !== undefined) void saveSettings(body, "agent-note");
    });
  on("agent-shell", () => ({ shell: (node("agent-shell") as HTMLSelectElement).value }));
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

function showStepCapError(invalid: boolean): void {
  node("stepcap-error").hidden = !invalid;
  if (!invalid) return input("agent-stepcap").removeAttribute("aria-invalid");
  input("agent-stepcap").setAttribute("aria-invalid", "true");
  setNote(node("agent-note"), undefined);
}

/** S8-R2-05: the shell list's "Automático" is built in script, so a language switch words it again. */
function retranslateShells(): void {
  const auto = (node("agent-shell") as HTMLSelectElement).querySelector<HTMLOptionElement>('option[value="auto"]');
  if (auto !== null) auto.textContent = t("agentShellAuto");
}

/** Loads what `page` shows; called by showSettings. */
export function showAdminSettings(page: string): void {
  if (page === "general") void loadSettings().then(renderMode);
  if (page === "privacidad") void loadPrivacy();
  if (page === "agente") void loadSettings().then(renderAgent);
}

export function initSettingsAdmin(): void {
  node("mode-group").addEventListener("click", (event) => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>("[data-mode]");
    if (button?.dataset.mode === undefined) return;
    void saveSettings({ mode: button.dataset.mode }, "mode-note").then(renderMode);
  });
  initAgent();
  initPrivacyLocal();
  onLangChange(() => {
    retranslateShells();
    if (hasAdmin() && !node("privacy-rows").closest("[hidden]")) void loadPrivacy();
  });
}
