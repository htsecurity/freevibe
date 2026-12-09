/**
 * Ajustes › Privacidad's local-AI block (web spec §4 P68, joined with S7, J2): "Usar solo IA local en
 * <proyecto>" is the TUI privacy card's "use Ollama only" for the project the settings act on (the open one
 * used most recently, target-project.ts). It turns on that project's Privado route (S7's `POST /private`,
 * idle-only like a model switch); with no local tools model the project itself asks whether to set one up.
 * "Configurar IA local" opens S7's Ajustes › IA local. Text only, in text nodes.
 */
import { planePost } from "../api.js";
import { localized, onLangChange, t } from "../i18n.js";
import { actionOf } from "../project/model-data.js";
import { setNote } from "./confirm-flow.js";
import { targetProject, trackProjects } from "./target-project.js";

const node = (id: string): HTMLElement => document.getElementById(id) as HTMLElement;

/** Shows the button for the target project, or hides it when no project is open. */
export function renderPrivacyLocal(): void {
  const button = node("privacy-local-use") as HTMLButtonElement;
  const project = targetProject();
  button.hidden = project === undefined;
  if (project !== undefined) button.textContent = t("privacyLocalUse", { p: project.name });
}

async function useLocalOnly(button: HTMLButtonElement): Promise<void> {
  const project = targetProject();
  if (project === undefined) return;
  button.disabled = true;
  const result = await planePost(`/app/api/projects/${project.pid}/private`, {}, actionOf);
  button.disabled = false;
  if (!result.ok) {
    setNote(node("privacy-local-note"), result.message !== undefined ? localized(result.message) : t("privacyLocalFailed"), "error");
    return;
  }
  const done = t("privacyLocalDone", { p: project.name });
  setNote(node("privacy-local-note"), result.data.status === "awaiting-consent" ? `${done} ${t("privacyLocalAsk")}` : done);
}

export function initPrivacyLocal(): void {
  const button = node("privacy-local-use") as HTMLButtonElement;
  button.addEventListener("click", () => void useLocalOnly(button));
  trackProjects(renderPrivacyLocal);
  onLangChange(renderPrivacyLocal);
}
