/**
 * Ajustes › Sistema, the S8 part (web spec §5.6): estado, uso y cuotas, diagnóstico, the page-token
 * switch (with its warning), the activity log, and "Apagar freevibe" behind the server's careful card,
 * after which the page shows how to start freevibe again.
 */
import { el } from "../dom.js";
import { planeGet, planePost } from "../api.js";
import { adminChecks } from "../admin-checks.js";
import { checks } from "../envelope.js";
import { lang, localized, onLangChange, t } from "../i18n.js";
import type { DoctorSectionWire, SystemStatus, UsageRowWire } from "../../src/web/protocol-admin.js";
import { statusState, stopStatusPolling } from "../status.js";
import { readyCount } from "../status-model.js";
import { detailOf, extraLines, headerText, stateText, stateTone, todayText, trainersText, usageLineText, type UsageContext } from "../usage-format.js";
import { confirmThrough, setNote } from "./confirm-flow.js";
import { loadSettings, saveSettings } from "./settings-admin.js";

/** Every line the server sends: the last 200 audit lines (§5.6, S8-R3-05; the route's AUDIT_VIEW_LINES). */
const AUDIT_SHOWN = 200;
const node = (id: string): HTMLElement => document.getElementById(id) as HTMLElement;
const row = (label: string, value: string): HTMLElement => el("li", { className: "row" }, [el("span", { className: "row-label", text: label }), el("code", { className: "row-value", text: value })]);

/** The last answers, so a language switch re-renders them without asking again (D28). */
let shown: { status?: SystemStatus; usage?: readonly UsageRowWire[]; usageAt?: number; doctor?: readonly DoctorSectionWire[] } = {};

async function loadStatus(): Promise<void> {
  const result = await planeGet("/app/api/system/status", adminChecks.status);
  node("sys-admin").hidden = !result.ok;
  if (!result.ok) return;
  shown = { ...shown, status: result.data };
  renderStatus(result.data);
}

function renderStatus(status: SystemStatus): void {
  // S8-R1-12: the sidebar's count when the gateway status is known, the server's otherwise.
  const gateway = statusState().status;
  const count = gateway !== undefined ? readyCount(gateway) : { ready: status.providersReady, total: status.providersTotal };
  node("sys-status").replaceChildren(
    row(t("statusProviders"), `${count.ready} / ${count.total}`),
    row(t("statusPort"), String(status.gateway.port)),
    row(t("baseUrl"), status.gateway.baseUrl),
  );
}

const usageContext = (): UsageContext => ({ t, locale: lang() === "es" ? "es-ES" : "en-GB" });

function usageDetail(row: UsageRowWire, ctx: UsageContext): HTMLElement {
  const detail = detailOf(row, ctx);
  const sources = detail.sources.map((source) => el("li", {}, [`${source.label}: `, el("a", { href: source.url, target: "_blank", rel: "noopener noreferrer", text: source.url })]));
  return el("details", { className: "usage-detail" }, [
    el("summary", { text: t("usageDetail") }),
    el("ul", {}, detail.lines.map((line) => el("li", { text: line }))),
    sources.length > 0 ? el("p", { className: "usage-sources", text: t("usageSources") }) : null,
    sources.length > 0 ? el("ul", {}, sources) : null,
  ]);
}

/** One provider as the TUI's `/uso` row: name, state, today, usage and reset, extra lines, and the detail. */
function usageNode(row: UsageRowWire, ctx: UsageContext): HTMLElement {
  return el("li", { className: "row usage-row", dataset: { provider: row.provider } }, [
    el("div", { className: "usage-head" }, [
      el("span", { className: "row-label", text: row.name }),
      el("span", { className: "usage-state", dataset: { tone: stateTone(row.state) }, text: stateText(row, ctx) }),
    ]),
    el("span", { className: "usage-today", text: todayText(row, ctx) }),
    el("p", { className: "usage-line", text: usageLineText(row, ctx) }),
    ...extraLines(row, ctx).map((line) => el("p", { className: "usage-extra", text: line })),
    usageDetail(row, ctx),
  ]);
}

async function loadUsage(refresh = false): Promise<void> {
  const button = node("usage-refresh") as HTMLButtonElement;
  if (refresh) {
    button.disabled = true;
    setNote(node("usage-note"), undefined);
  }
  const result = refresh ? await planePost("/app/api/usage/refresh", {}, adminChecks.usage) : await planeGet("/app/api/usage", adminChecks.usage);
  button.disabled = false;
  // A failed «Actualizar» says so, as Diagnóstico does (S8-R3-06).
  if (!result.ok) return refresh ? setNote(node("usage-note"), t("provActionFailed"), "error") : undefined;
  shown = { ...shown, usage: result.data, usageAt: Date.now() };
  renderUsage(result.data);
}

/** Every catalog provider, idle ones with a dash, as `/uso` lists them (S8-R2-01). */
function renderUsage(usage: readonly UsageRowWire[]): void {
  const ctx = usageContext();
  node("usage-header").textContent = headerText(shown.usageAt ?? Date.now(), ctx);
  node("usage-rows").replaceChildren(...(usage.length > 0 ? usage.map((row) => usageNode(row, ctx)) : [el("li", { className: "empty-list", text: t("usageNone") })]));
  const trainers = trainersText(usage, ctx);
  node("usage-trainers").textContent = trainers ?? "";
  node("usage-trainers").hidden = trainers === undefined;
}

function doctorSection(section: DoctorSectionWire): HTMLElement {
  return el("section", { className: "doctor-section" }, [
    el("h4", { className: "group-title", text: localized(section.title) }),
    el("ul", { className: "rows" }, section.checks.map((check) => el("li", { className: "row", dataset: { check: check.status } }, [
      el("span", { className: "row-label", text: localized(check.label) }),
      check.fix !== undefined ? el("code", { className: "row-desc", text: localized(check.fix) }) : null,
    ]))),
  ]);
}

async function runDoctor(): Promise<void> {
  const out = node("doctor-out");
  out.replaceChildren(el("p", { className: "group-note", text: t("doctorRunning") }));
  const result = await planeGet("/app/api/system/doctor", adminChecks.doctor);
  if (!result.ok) return void out.replaceChildren(el("p", { className: "group-note", text: t("provActionFailed") }));
  shown = { ...shown, doctor: result.data };
  out.replaceChildren(...result.data.map(doctorSection));
}

/** D28: a language switch redraws the rows built from the server's facts. */
function rerender(): void {
  if (shown.status !== undefined) renderStatus(shown.status);
  if (shown.usage !== undefined) renderUsage(shown.usage);
  if (shown.doctor !== undefined) node("doctor-out").replaceChildren(...shown.doctor.map(doctorSection));
}

async function loadAudit(): Promise<void> {
  const result = await planeGet("/app/api/system/audit", adminChecks.audit);
  if (!result.ok) return;
  const format = new Intl.DateTimeFormat(lang() === "es" ? "es-ES" : "en-GB", { dateStyle: "short", timeStyle: "short" });
  const lines = result.data.slice(0, AUDIT_SHOWN);
  node("audit-rows").replaceChildren(...(lines.length > 0
    ? lines.map((line) => row(format.format(line.at), [line.event, ...Object.entries(line.fields).map(([key, value]) => `${key}=${String(value)}`)].join(" ")))
    : [el("li", { className: "empty-list", text: t("auditEmpty") })]));
}

async function loadTokenSwitch(): Promise<void> {
  const settings = await loadSettings();
  (node("token-page") as HTMLInputElement).checked = settings?.dashboardTokenInPage === true;
}

async function shutdown(): Promise<void> {
  const outcome = await confirmThrough(planePost("/app/api/system/shutdown", {}, checks.consent), node("shutdown-card"), "shutdown-card-title");
  if (outcome === "failed") return setNote(node("shutdown-note"), t("provActionFailed"), "error");
  if (outcome !== "confirmed") return;
  stopStatusPolling();
  node("app").hidden = true;
  node("closed").hidden = false;
  node("closed-h1").focus();
}

export function showSystemAdmin(): void {
  void loadStatus();
  void loadUsage();
  void loadAudit();
  void loadTokenSwitch();
}

export function initSystemAdmin(): void {
  onLangChange(rerender);
  node("usage-refresh").addEventListener("click", () => void loadUsage(true));
  node("doctor-run").addEventListener("click", () => void runDoctor());
  node("shutdown").addEventListener("click", () => void shutdown());
  node("token-page").addEventListener("change", () => void saveSettings({ dashboardTokenInPage: (node("token-page") as HTMLInputElement).checked }, "token-page-note"));
}
