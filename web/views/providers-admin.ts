/**
 * Proveedores actions (web spec §9): the admin rows (status, key source, privacy) behind the read-only
 * list, Conectar / Quitar clave per row, Probar (all or one) with the run polled until it is done,
 * Recargar claves, and the custom API form. Every action that asks goes through the server's card.
 */
import { el } from "../dom.js";
import { planeDelete, planeGet, planePost } from "../api.js";
import { adminChecks } from "../admin-checks.js";
import { verdictKey } from "../admin-format.js";
import { checks } from "../envelope.js";
import { localized, onLangChange, t } from "../i18n.js";
import type { MessageKey } from "../i18n-strings.js";
import type { ProviderRowWire, ProviderTestRowWire } from "../../src/web/protocol-admin.js";
import { refreshStatus } from "../status.js";
import { confirmThrough, setNote, sleep } from "./confirm-flow.js";
import { initKeyDialog, openKeyDialog, secretInput } from "./key-dialog.js";

const POLL_MS = 700;
const MAX_POLLS = 120;
const PRIVACY_KEYS: Readonly<Record<string, MessageKey>> = { local: "privacyTagLocal", "no-training": "privacyNoTraining", "may-train": "privacyMayTrain", unknown: "privacyTagUnknown" };

let rows: ReadonlyMap<string, ProviderRowWire> = new Map();
let rerender: () => void = () => undefined;
let changeListeners: readonly (() => void)[] = [];

/** Called after a key, custom API or reload changed the providers (onboarding re-reads its facts). */
export function onProvidersChanged(listener: () => void): void {
  changeListeners = [...changeListeners, listener];
}

const node = (id: string): HTMLElement => document.getElementById(id) as HTMLElement;
const input = (id: string): HTMLInputElement => document.getElementById(id) as HTMLInputElement;
const note = (text: string | undefined, tone?: "error"): void => setNote(node("prov-note"), text, tone);

export function adminRow(id: string): ProviderRowWire | undefined {
  return rows.get(id);
}

/** §9.1: the server's row order (the picker's connectOrder, custom APIs last); empty without admin rows. */
export function adminOrder(): readonly string[] {
  return [...rows.keys()];
}

export async function loadProviderRows(): Promise<void> {
  const result = await planeGet("/app/api/providers", adminChecks.providers);
  rows = result.ok ? new Map(result.data.map((row) => [row.id, row])) : new Map();
  node("prov-actions").hidden = !result.ok;
  rerender();
}

/** S8-R2-06: when a re-render replaced the focused control, focus the same row's first action, else the page heading. */
function keepFocus(rowId: string | undefined): void {
  const active = document.activeElement;
  if (active instanceof HTMLElement && active.isConnected && active !== document.body) return;
  const row = rowId !== undefined ? document.querySelector<HTMLElement>(`#providers li.prov[data-provider="${CSS.escape(rowId)}"]`) : null;
  (row?.querySelector<HTMLElement>("button, a[href]") ?? node("prov-h1")).focus();
}

/** After a change the admin rows and the gateway's own list (read from /api/status) both follow at once. */
async function afterChange(message: string, rowId?: string): Promise<void> {
  note(message);
  await Promise.all([loadProviderRows(), refreshStatus()]);
  for (const listener of changeListeners) listener();
  keepFocus(rowId);
}

async function removeKey(row: ProviderRowWire): Promise<void> {
  // S8-R2-04: an earlier note must not read as this action's outcome when it is cancelled.
  note(undefined);
  const outcome = await confirmThrough(planeDelete(`/app/api/providers/${row.id}/key`, checks.consent), node("prov-card"), "prov-card-title");
  if (outcome === "failed") return note(t("provActionFailed"), "error");
  if (outcome !== "confirmed") return;
  await afterChange(t("provKeyRemoved"), row.id);
  // §9.3: the stored copy is gone, but the environment still sets the key.
  const after = rows.get(row.id);
  if (after?.keySource === "env") note(`${t("provKeyRemoved")} ${t("provKeyStillEnv", { env: after.keyEnv ?? "" })}`);
}

/** S8-R2-07: freevibe's own detail in the page's language; a provider's text as it came. */
const detailOf = (row: ProviderTestRowWire): string | undefined => (row.detailText !== undefined ? localized(row.detailText) : row.detail);

function testRow(row: ProviderTestRowWire): HTMLElement {
  const verdict = t(verdictKey(row.verdict));
  const chat = row.chat !== undefined ? ` · chat ${t(verdictKey(row.chat.verdict))} (${row.chat.model})` : "";
  return el("li", { className: "row", dataset: { verdict: row.verdict } }, [
    el("span", { className: "row-label", text: row.name }),
    el("span", { className: "row-value", text: `${verdict} · ${row.ms} ms${chat}` }),
    detailOf(row) !== undefined ? el("span", { className: "row-desc", text: detailOf(row) }) : null,
  ]);
}

/** The last Probar rows, so a language switch words them again without a new run (D28, S8-R2-07). */
let testRows: readonly ProviderTestRowWire[] = [];

async function pollTest(): Promise<void> {
  const list = node("prov-test-rows");
  list.hidden = false;
  for (let poll = 0; poll < MAX_POLLS; poll += 1) {
    const run = await planeGet("/app/api/providers/test", adminChecks.testRun);
    if (!run.ok) return note(t("provActionFailed"), "error");
    testRows = run.data.rows;
    list.replaceChildren(...testRows.map(testRow));
    if (run.data.state === "done") return note(run.data.rows.length > 0 ? t("provTestDone") : t("provTestNone"));
    await sleep(POLL_MS);
  }
}

export async function startTest(provider?: string): Promise<void> {
  note(undefined);
  const chat = input("prov-test-chat").checked;
  const body = { ...(provider !== undefined ? { provider } : {}), ...(chat ? { chat } : {}) };
  const outcome = await confirmThrough(planePost("/app/api/providers/test", body, checks.consent), node("prov-card"), "prov-card-title");
  if (outcome === "failed") return note(t("provActionFailed"), "error");
  if (outcome !== "confirmed") return;
  note(t("provTesting"));
  await pollTest();
}

async function reloadKeys(): Promise<void> {
  const result = await planePost("/app/api/system/reload", {}, adminChecks.reload);
  if (!result.ok) return note(t("provActionFailed"), "error");
  await afterChange(result.data.restart === "now" ? t("provReloaded") : t("provReloadedLater"));
}

/** The admin part of one provider row: privacy, key source and its buttons; null without admin rows. */
export function adminActions(id: string): HTMLElement | null {
  const row = rows.get(id);
  if (row === undefined) return null;
  const buttons: HTMLElement[] = [];
  // SC-24: no key is offered to a loopback port another user of this computer owns.
  const connectable = row.needsKey && row.keyEnv !== undefined && row.otherUser !== true;
  if (connectable && row.keySource === "none") buttons.push(button("provConnect", () => openKeyDialog(row), "btn btn-primary"), signupLink(row));
  if (connectable && row.keySource === "file") buttons.push(button("provChangeKey", () => openKeyDialog(row)));
  if (row.keyInFile === true) buttons.push(button("provRemoveKey", () => void removeKey(row)));
  if (row.status === "connected" || row.status === "keyless" || row.status === "local-running") buttons.push(button("provTestOne", () => void startTest(row.id)));
  if (row.custom) buttons.push(button("customRemove", () => void removeCustom(row)));
  return el("div", { className: "prov-admin" }, [
    el("span", { className: "tag", dataset: { privacy: row.privacy }, title: localized(row.privacyNote), text: t(PRIVACY_KEYS[row.privacy] ?? "privacyTagUnknown") }),
    row.keySource !== "none" ? el("span", { className: "tag", text: t(row.keySource === "env" ? "provKeyEnv" : "provKeyFile") }) : null,
    el("span", { className: "set-actions" }, buttons),
  ]);
}

/** P36 "Crear cuenta": the provider's sign-up page in a new tab. */
function signupLink(row: ProviderRowWire): HTMLElement {
  return el("a", { className: "btn btn-ghost", href: row.urls.signup, target: "_blank", rel: "noopener noreferrer" }, [
    el("span", { dataset: { i18n: "provSignup" }, text: t("provSignup") }),
    el("span", { className: "sr-only", text: ` ${t("opensNewTab")}` }),
  ]);
}

function button(key: MessageKey, onClick: () => void, className = "btn"): HTMLButtonElement {
  const node = el("button", { type: "button", className, dataset: { i18n: key }, text: t(key) });
  node.addEventListener("click", onClick);
  return node;
}

/* ───────── custom API (§9.4) ───────── */

const customDialog = (): HTMLDialogElement => document.getElementById("custom-dialog") as HTMLDialogElement;

function customBody(): Record<string, unknown> {
  const key = input("cu-key").value.trim();
  const models = input("cu-models").value.split(",").map((model) => model.trim()).filter((model) => model !== "");
  return {
    name: input("cu-name").value.trim(),
    baseUrl: input("cu-url").value.trim(),
    protocol: (document.getElementById("cu-protocol") as HTMLSelectElement).value,
    tier: (document.getElementById("cu-tier") as HTMLSelectElement).value,
    models,
    ...(key !== "" ? { key } : {}),
    ...(input("cu-check").checked ? { check: true } : {}),
  };
}

async function saveCustom(): Promise<void> {
  const body = customBody();
  input("cu-key").value = "";
  setNote(node("cu-error"), undefined);
  const result = await planePost("/app/api/providers/custom", body, adminChecks.customSaved);
  if (!result.ok) return setNote(node("cu-error"), result.message !== undefined ? localized(result.message) : t("provActionFailed"), "error");
  customDialog().close();
  await afterChange(t("customSaved"));
}

/** S8-R2-04: Quitar API deletes the stored key too, so the server asks first, as Quitar clave does. */
async function removeCustom(row: ProviderRowWire): Promise<void> {
  note(undefined);
  const outcome = await confirmThrough(planeDelete(`/app/api/providers/custom/${row.id}`, checks.consent), node("prov-card"), "prov-card-title");
  if (outcome === "failed") return note(t("provActionFailed"), "error");
  if (outcome !== "confirmed") return;
  await afterChange(t("customRemoved"));
}

function openCustom(): void {
  for (const id of ["cu-name", "cu-url", "cu-key", "cu-models"]) input(id).value = "";
  setNote(node("cu-error"), undefined);
  customDialog().showModal();
  input("cu-name").focus();
}

export function initProvidersAdmin(render: () => void): void {
  rerender = render;
  onLangChange(() => node("prov-test-rows").replaceChildren(...testRows.map(testRow)));
  initKeyDialog((message) => void afterChange(message), (message) => note(message, "error"));
  node("cu-key-slot").replaceChildren(secretInput("cu-key", "cu-key-label", true));
  node("prov-test").addEventListener("click", () => void startTest());
  node("prov-reload").addEventListener("click", () => void reloadKeys());
  node("prov-custom").addEventListener("click", openCustom);
  node("cu-save").addEventListener("click", () => void saveCustom());
  node("cu-cancel").addEventListener("click", () => customDialog().close());
  customDialog().addEventListener("close", () => {
    input("cu-key").value = "";
  });
}
