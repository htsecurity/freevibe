/**
 * Ajustes › IA local (web spec §5.6, §8.3, P25, P27): Ollama's state on this computer, its models (only
 * ones that run here: never a `:cloud` or remote-served one, the server's rule), "Usar este" (= /local:
 * saved as the local model, open projects restart now or after their turn, the target project switches to
 * the local route), "Descargar un modelo" (local-download.ts), the context size and "Pensar más". Context
 * and thinking go through `PUT /settings`
 * (S8's route; both are restart settings, D21).
 */
import { planeGet, planePut } from "../api.js";
import { byId, el } from "../dom.js";
import { checks } from "../envelope.js";
import type { MessageKey } from "../i18n-strings.js";
import { lang, localized, t } from "../i18n.js";
import { initDownloads, renderDownloads } from "./local-download.js";
import { localRowNote } from "./local-reason.js";
import { downloadsOf, type DownloadRow, type PullView } from "./local-data.js";
import { localOf, localUseOf, type LocalRow, type LocalView } from "./settings-data.js";
import { targetProject } from "./target-project.js";

export const MIN_LOCAL_CTX = 4_096;
export const MAX_LOCAL_CTX = 1_048_576;
const GB = 1_000_000_000;
/** Ollama's own download page (a fixed https link; the shell's markup loads and links nothing off-host). */
const OLLAMA_DOWNLOAD_URL = "https://ollama.com/download";

function say(id: "local-note" | "local-settings-note", text: string, tone?: "error"): void {
  const node = byId(id, HTMLElement);
  node.textContent = text;
  if (tone === undefined) delete node.dataset.tone;
  else node.dataset.tone = tone;
}

const count = (value: number): string => value.toLocaleString(lang() === "es" ? "es-ES" : "en");

/** Size, context, recommended, and the reason it cannot be used (or a custom server's note), as the terminal says them. */
function facts(row: LocalRow): string {
  const size = row.sizeBytes !== undefined ? [t("localSize", { n: (Math.round((row.sizeBytes / GB) * 10) / 10).toLocaleString(lang() === "es" ? "es-ES" : "en") })] : [];
  const context = row.contextLength !== undefined ? [t("localContextOf", { n: count(row.contextLength) })] : [];
  const flags: MessageKey[] = row.recommended ? ["localRecommended"] : [];
  const note = localRowNote(row);
  return [...size, ...context, ...flags.map((key) => t(key)), ...(note !== undefined ? [note] : [])].join(" · ");
}

function modelRow(row: LocalRow, current: string | undefined): HTMLElement {
  const inUse = row.id === current;
  // A custom server's model is not an Ollama model: it is picked in the model picker, never saved here.
  const action = inUse
    ? el("span", { className: "status", dataset: { state: "ready" }, text: t("localInUse") })
    : row.toolsUnknown === true
      ? null
      : el("button", { type: "button", className: "btn", dataset: { use: row.id }, text: t("localUse"), ...(row.eligible ? {} : { disabled: true }) });
  if (action instanceof HTMLButtonElement) action.addEventListener("click", () => void useModel(row.id, action));
  return el("li", { className: "row local-row", dataset: { model: row.id, eligible: String(row.eligible) } }, [
    el("span", { className: "row-value", text: row.id }),
    el("span", { className: "row-desc", text: facts(row) }),
    el("span", { className: "row-actions" }, action === null ? [] : [action]),
  ]);
}

function stateText(view: LocalView): string {
  if (view.otherUser) return t("localOtherUser");
  if (!view.running) return t("localNotRunning");
  return view.models.some((row) => row.eligible && row.toolsUnknown !== true) ? "" : t("localEmpty");
}

function render(view: LocalView): void {
  byId("local-state", HTMLElement).textContent = stateText(view);
  byId("local-missing", HTMLElement).hidden = view.running && !view.otherUser;
  byId("local-models", HTMLElement).replaceChildren(...view.models.map((row) => modelRow(row, view.current)));
  byId("local-ctx", HTMLInputElement).value = view.numCtx !== undefined ? String(view.numCtx) : "";
  byId("local-think", HTMLInputElement).checked = view.thinking;
  byId("local-window", HTMLElement).textContent = view.window !== undefined ? t("localWindow", { n: count(view.window) }) : "";
}

interface LocalPage { readonly view: LocalView; readonly downloads: readonly DownloadRow[]; readonly pull?: PullView }

function localPageOf(data: unknown): LocalPage | undefined {
  const view = localOf(data);
  return view !== undefined ? { view, ...downloadsOf(data) } : undefined;
}

export async function loadLocal(): Promise<void> {
  const result = await planeGet("/app/api/models/local", localPageOf);
  if (!result.ok) return;
  render(result.data.view);
  renderDownloads(result.data.downloads, result.data.pull, result.data.view.running && !result.data.view.otherUser);
}

async function useModel(model: string, button: HTMLButtonElement): Promise<void> {
  button.disabled = true;
  const pid = targetProject()?.pid;
  const result = await planePut("/app/api/models/local", pid === undefined ? { model } : { model, pid }, localUseOf);
  if (!result.ok) {
    button.disabled = false;
    return say("local-note", result.message !== undefined ? localized(result.message) : t("localUseFailed"), "error");
  }
  say("local-note", t(result.data.restart === "now" ? "localUsedNow" : "localUsedAfter", { m: result.data.model }));
  await loadLocal();
}

/** Saves one field; false when the server did not take it (the note says so). */
async function saveSettings(patch: { readonly localNumCtx: number } | { readonly thinking: boolean }): Promise<boolean> {
  const result = await planePut("/app/api/settings", patch, checks.any);
  say("local-settings-note", t(result.ok ? "localSaved" : "localSaveFailed"), result.ok ? undefined : "error");
  return result.ok;
}

/** "Pensar más": a save the server refused puts the tick back, so the page never shows a value it does not have. */
async function saveThink(think: HTMLInputElement): Promise<void> {
  const wanted = think.checked;
  think.disabled = true;
  const saved = await saveSettings({ thinking: wanted });
  think.disabled = false;
  if (!saved) think.checked = !wanted;
}

/** "8192", "8.192" or "8,192" → 8192; undefined outside 4,096–1,048,576. */
export function contextValue(raw: string): number | undefined {
  const digits = raw.trim().replace(/[.,\s]/gu, "");
  if (!/^\d{1,8}$/u.test(digits)) return undefined;
  const value = Number(digits);
  return value >= MIN_LOCAL_CTX && value <= MAX_LOCAL_CTX ? value : undefined;
}

export function initLocal(): void {
  initDownloads(loadLocal);
  byId("local-download", HTMLAnchorElement).href = OLLAMA_DOWNLOAD_URL;
  byId("local-check", HTMLButtonElement).addEventListener("click", () => void loadLocal());
  byId("local-ctx-form", HTMLFormElement).addEventListener("submit", (event) => {
    event.preventDefault();
    const value = contextValue(byId("local-ctx", HTMLInputElement).value);
    if (value === undefined) return say("local-settings-note", t("localCtxInvalid"), "error");
    void saveSettings({ localNumCtx: value });
  });
  const think = byId("local-think", HTMLInputElement);
  think.addEventListener("change", () => void saveThink(think));
}
