/**
 * Conectar, now Ajustes › Herramientas (P104): the base URL, the gateway key behind a mask, the model
 * names. The mask carries no key characters (D19); "Mostrar" and "Copiar" (every time) fetch the key with
 * `purpose:"show"`, which the server audits and rate-limits (D13). Without an app session the key can
 * only come from the page itself (opt-in or no plane).
 */
import { announce, byId, el } from "../dom.js";
import { hasAppSession, planeGet, planePost } from "../api.js";
import { checks } from "../envelope.js";
import { onGatewayTokenForgotten, pageToken } from "../gateway.js";
import { lang, localized, onLangChange, t } from "../i18n.js";
import { FALLBACK_ALIASES } from "../status-model.js";
import { onStatus, statusState } from "../status.js";
import { copyWithFeedback } from "./clipboard.js";
import { renderSlice } from "./slice.js";

const TOKEN_PREFIX = "fv-local-";
const MASK = "••••••••••••";

interface ConnectState {
  readonly baseUrl: string;
  readonly masked: string;
  /** The key while "Mostrar" is on; dropped when it is turned off. */
  readonly revealed: string | undefined;
}

let view: ConnectState = { baseUrl: `${window.location.origin}/v1`, masked: "", revealed: undefined };

function maskOf(token: string | undefined): string {
  if (token === undefined) return "";
  return `${token.startsWith(TOKEN_PREFIX) ? TOKEN_PREFIX : ""}${MASK}`;
}

function render(): void {
  byId("baseurl", HTMLElement).textContent = statusState().status?.baseUrl || view.baseUrl;
  byId("apikey", HTMLElement).textContent = view.revealed ?? (view.masked || t("keyUnavailable"));
  const reveal = byId("reveal", HTMLButtonElement);
  reveal.setAttribute("aria-pressed", String(view.revealed !== undefined));
  reveal.textContent = t(view.revealed !== undefined ? "hide" : "show");
  reveal.dataset.i18n = view.revealed !== undefined ? "hide" : "show";
  const routes = statusState().status?.routes;
  const rows = (routes && routes.length ? routes : FALLBACK_ALIASES).map((route) => ({ alias: route.alias, text: localized(route.description) }));
  renderSlice("aliases", { rows, lang: lang() }, () => {
    byId("aliases", HTMLElement).replaceChildren(...rows.map((row) => el("li", { className: "row" }, [el("code", { className: "alias", text: row.alias }), el("span", { className: "row-desc", text: row.text })])));
  });
}

/** The full key for "Mostrar" / "Copiar": the audited `purpose:"show"`, or the page's own copy. */
async function fullKey(): Promise<string | undefined> {
  if (!hasAppSession()) return pageToken();
  const result = await planePost("/app/api/tools/connection/token", { purpose: "show" }, checks.token);
  if (result.ok) return result.data.token;
  announce("copy-status", result.message ? localized(result.message) : t("copyFailed"));
  return undefined;
}

async function toggleReveal(): Promise<void> {
  if (view.revealed !== undefined) {
    view = { ...view, revealed: undefined };
    render();
    return;
  }
  const key = await fullKey();
  if (key !== undefined) view = { ...view, revealed: key };
  render();
}

/**
 * "Copiar" always asks for the key (S4-R3-04): one shown earlier may have been rotated in another tab or
 * on another port since. A shown key is replaced by the one copied.
 */
async function copyKey(button: HTMLElement): Promise<void> {
  const key = await fullKey();
  if (key === undefined) return;
  if (view.revealed !== undefined && view.revealed !== key) {
    view = { ...view, revealed: key };
    render();
  }
  await copyWithFeedback(button, key, t("apiKey"));
}

/** Loads the base URL and mask when Ajustes › Herramientas opens. */
export async function loadConnection(): Promise<void> {
  if (!hasAppSession()) {
    view = { ...view, masked: maskOf(pageToken()) };
    render();
    return;
  }
  const result = await planeGet("/app/api/tools/connection", checks.connection);
  if (result.ok) view = { ...view, baseUrl: result.data.baseUrl, masked: result.data.tokenMasked };
  render();
}

/** Forgets a shown key (on leaving the page or losing the session). */
export function hideKey(): void {
  if (view.revealed === undefined) return;
  view = { ...view, revealed: undefined };
  render();
}

export function initConnect(): void {
  byId("reveal", HTMLButtonElement).addEventListener("click", () => void toggleReveal());
  const copyBase = byId("copy-baseurl", HTMLButtonElement);
  copyBase.addEventListener("click", () => void copyWithFeedback(copyBase, byId("baseurl", HTMLElement).textContent ?? "", t("baseUrl")));
  const copyApiKey = byId("copy-apikey", HTMLButtonElement);
  copyApiKey.addEventListener("click", () => void copyKey(copyApiKey));
  onStatus(render);
  onLangChange(render);
  // The page learned the key changed (a 401 after a rotation, or the session ended): a shown key is stale.
  onGatewayTokenForgotten(hideKey);
  render();
}
