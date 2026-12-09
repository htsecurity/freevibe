/**
 * Ajustes › IA local "Descargar un modelo" (web spec §8.3, S7-R2-03): the catalog models not installed yet;
 * "Descargar" asks `confirm/local-setup` on the server (size and free disk on the card) and draws it here.
 * After "Sí" the server pulls in the background: the hub's `local-progress` frames move the bar, and the
 * end (success or failure) reloads the page's lists, so a downloaded model shows under "Modelos instalados".
 */
import { planeGet, planePost } from "../api.js";
import { byId, el } from "../dom.js";
import { checks } from "../envelope.js";
import { lang, localized, t } from "../i18n.js";
import { onLocalProgress } from "../project/hub.js";
import { showInlineConsent } from "./inline-consent.js";
import { pullStateOf, type DownloadRow, type PullView } from "./local-data.js";

const END_PHASES = new Set(["success", "failed"]);
const STARTING_PHASES = new Set(["starting", "pulling manifest"]);

let pull: PullView | undefined;
let asking = false;
let reload: () => Promise<void> = async () => undefined;

const gb = (value: number): string => value.toLocaleString(lang() === "es" ? "es-ES" : "en", { maximumFractionDigits: 1 });

function say(text: string, tone?: "error"): void {
  const node = byId("local-get-note", HTMLElement);
  node.textContent = text;
  if (tone === undefined) delete node.dataset.tone;
  else node.dataset.tone = tone;
}

function pullText(view: PullView): string {
  if (view.state === "done") return t("localPullDone", { m: view.model });
  if (view.state === "failed") return t("localPullFailed", { m: view.model, r: view.reason !== undefined ? localized(view.reason) : view.phase });
  if (STARTING_PHASES.has(view.phase)) return t("localPullStarting", { m: view.model });
  if (view.phase === "downloading") return t("localPullRunning", { m: view.model, p: String(view.pct) });
  return t("localPullChecking", { m: view.model });
}

function renderPull(): void {
  const box = byId("local-pull", HTMLElement);
  box.hidden = pull === undefined;
  if (pull === undefined) return;
  box.dataset.state = pull.state;
  byId("local-pull-text", HTMLElement).textContent = pullText(pull);
  byId("local-pull-bar", HTMLProgressElement).value = pull.pct;
  for (const button of document.querySelectorAll<HTMLButtonElement>("#local-get-list button[data-download]")) button.disabled = !canAsk(button.dataset.fits === "true");
}

const canAsk = (fits: boolean): boolean => fits && !asking && pull?.state !== "running";

function facts(row: DownloadRow): string {
  const size = row.downloadGb !== undefined ? [t("localSize", { n: gb(row.downloadGb) })] : [];
  const flags = [...(row.recommended ? [t("localRecommended")] : []), ...(!row.fits ? [t("localGetNeeds", { n: gb(row.minMemoryGb) })] : [])];
  return [row.id, ...size, ...flags].join(" · ");
}

function downloadRow(row: DownloadRow): HTMLElement {
  const button = el("button", { type: "button", className: "btn", dataset: { download: row.id, fits: String(row.fits) }, text: t("localGetAction"), ...(canAsk(row.fits) ? {} : { disabled: true }) });
  button.addEventListener("click", () => void ask(row.id));
  return el("li", { className: "row local-row", dataset: { model: row.id, fits: String(row.fits) } }, [
    el("span", { className: "row-value", text: row.name }),
    el("span", { className: "row-desc", text: facts(row) }),
    el("span", { className: "row-actions" }, [button]),
  ]);
}

/** Draws the list (shown only while this user's Ollama runs here) and the running or last pull. */
export function renderDownloads(rows: readonly DownloadRow[], latest: PullView | undefined, shown: boolean): void {
  byId("local-get", HTMLElement).hidden = !shown;
  pull = latest;
  byId("local-get-list", HTMLElement).replaceChildren(...rows.map(downloadRow));
  if (rows.length === 0 && shown) say(t("localGetNone"));
  else if (byId("local-get-note", HTMLElement).dataset.tone === undefined) say("");
  renderPull();
}

async function refreshPull(): Promise<void> {
  const result = await planeGet("/app/api/models/local/setup", pullStateOf);
  if (!result.ok) return;
  pull = result.data.pull;
  renderPull();
}

async function ask(model: string): Promise<void> {
  asking = true;
  say("");
  renderPull();
  const result = await planePost("/app/api/models/local/setup", { model }, checks.consent);
  if (!result.ok) {
    asking = false;
    renderPull();
    return say(result.message !== undefined ? localized(result.message) : t("localGetAskFailed"), "error");
  }
  showInlineConsent(byId("local-get-card", HTMLElement), "local-get-card-title", result.data, (value, ok) => {
    asking = false;
    if (!ok) {
      renderPull();
      return say(t("localGetAskFailed"), "error");
    }
    if (value === "yes") void refreshPull();
    else renderPull();
  });
}

function onProgress(event: { readonly pct: number; readonly phase: string }): void {
  if (END_PHASES.has(event.phase)) {
    void reload();
    return;
  }
  if (pull === undefined || pull.state !== "running") {
    void refreshPull();
    return;
  }
  pull = { ...pull, pct: event.pct, phase: event.phase };
  renderPull();
}

export function initDownloads(load: () => Promise<void>): void {
  reload = load;
  onLocalProgress(onProgress);
}
