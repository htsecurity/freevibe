/**
 * Onboarding (web spec §5.7) at #/bienvenida: language first when it was never chosen, then the ways to
 * start (the keyless provider, OpenRouter's key in the Conectar dialog, local AI with Ollama) or skip.
 * Finishing or skipping saves `webOnboarded`, so a first visit to `/` only lands here once. Also the
 * one-time Spanish offer (`spanishOffered`) for an English panel in a Spanish browser. A launch language
 * (`freevibe web --lang`) leads the language card and holds the offer back: it was asked for this launch only.
 */
import { el } from "../dom.js";
import { planeGet } from "../api.js";
import { adminChecks } from "../admin-checks.js";
import { lang, launchLanguage, onLangChange, setLang, t } from "../i18n.js";
import type { KeylessOffer, OnboardingState } from "../../src/web/protocol-admin.js";
import { adminRow, loadProviderRows, onProvidersChanged } from "./providers-admin.js";
import { openKeyDialog } from "./key-dialog.js";
import { saveSettings } from "./settings-admin.js";
import { setNote } from "./confirm-flow.js";
import { readyCount } from "../status-model.js";
import { hubCardHoldsFocus } from "../project/hub.js";
import { statusState } from "../status.js";

const node = (id: string): HTMLElement => document.getElementById(id) as HTMLElement;
const OLLAMA_DOWNLOAD = "https://ollama.com/download";
/** Skipped in this page load: the card stays away until the next visit (nothing is saved). */
/** The language card was answered or skipped in this page: it never shows again here (UI-02). */
let languageSkipped = false;
/** The last facts drawn, so a language switch redraws the choices without asking again (D28). */
let lastState: OnboardingState | undefined;
const inDesktop = (): boolean => document.documentElement.dataset.desktop === "true";

function choice(text: string, note: string | undefined, onClick: () => void, primary = false, extra: HTMLElement | null = null): HTMLElement {
  const button = el("button", { type: "button", className: primary ? "btn btn-primary" : "btn", text });
  button.addEventListener("click", onClick);
  return el("li", { className: "row welcome-choice" }, [button, note !== undefined ? el("span", { className: "row-desc", text: note }) : null, extra]);
}

/** §5.7 "Empezar gratis ya": the hourly limit, the shared-network note and "puede entrenar" (the TUI trust card's facts). */
function keylessNote(keyless: KeylessOffer): string {
  const limit = keyless.hourly === undefined
    ? t("welcomeKeylessFree")
    : t(keyless.shared ? "welcomeKeylessShared" : "welcomeKeylessHourly", { n: keyless.hourly });
  return keyless.mayTrain ? `${limit} ${t("welcomeKeylessTrains")}` : limit;
}

/** §5.7 local card without Ollama: [Descargar Ollama ↗], "Después pulsa Comprobar" and Comprobar, which asks again. */
function ollamaSetup(state: OnboardingState): HTMLElement | null {
  if (state.ollama.running || state.ollama.otherUser) return null;
  const check = el("button", { type: "button", className: "btn btn-ghost", text: t("welcomeOllamaCheck") });
  check.addEventListener("click", () => void showOnboarding());
  return el("span", { className: "set-actions" }, [
    el("a", { className: "btn btn-ghost", href: OLLAMA_DOWNLOAD, target: "_blank", rel: "noopener noreferrer" }, [
      `${t("welcomeOllamaDownload")} ↗`,
      el("span", { className: "sr-only", text: ` ${t("opensNewTab")}` }),
    ]),
    el("span", { className: "row-desc", text: t("welcomeOllamaThen") }),
    check,
  ]);
}

async function finish(target = "#/"): Promise<void> {
  await saveSettings({ webOnboarded: true });
  window.location.hash = target;
}

function localNote(state: OnboardingState): string {
  if (state.ollama.otherUser) return t("welcomeLocalOther");
  if (!state.ollama.running) return t("welcomeLocalOff");
  if (state.ollama.toolModels.length > 0) return t("welcomeLocalModels", { m: state.ollama.toolModels.join(", ") });
  return t("welcomeLocalNone", { m: state.ollama.recommended ?? "qwen3-coder" });
}

async function connectOpenRouter(): Promise<void> {
  await loadProviderRows();
  const row = adminRow("openrouter");
  setNote(node("welcome-note"), undefined);
  if (row !== undefined) openKeyDialog(row, { onEnded: (message) => setNote(node("welcome-note"), message, "error") });
}

/**
 * P12: the language card preselects this launch's language (`web --lang`), else the browser's; Esc or Saltar
 * close it and save nothing.
 */
function showLanguageCard(needed: boolean): void {
  const card = node("welcome-lang");
  const wasHidden = card.hidden;
  card.hidden = !needed || languageSkipped;
  if (card.hidden || !wasHidden) return;
  const preselected = launchLanguage() ?? (navigator.language.toLowerCase().startsWith("es") ? "es" : "en");
  const buttons = [...card.querySelectorAll<HTMLButtonElement>("[data-welcome-lang]")];
  for (const button of buttons) button.setAttribute("aria-pressed", String(button.dataset.welcomeLang === preselected));
  // A first run's own folder card keeps focus (polish F2): its 1 and Enter answer it; the language waits.
  if (!hubCardHoldsFocus()) buttons.find((button) => button.dataset.welcomeLang === preselected)?.focus();
}

function skipLanguage(): void {
  languageSkipped = true;
  node("welcome-lang").hidden = true;
  node("welcome-h1").focus();
}

function render(state: OnboardingState): void {
  if (lastState === undefined && inDesktop()) {
    const services = node("welcome-services");
    if (services instanceof HTMLDetailsElement) services.open = false;
  }
  lastState = state;
  // Desktop already has the language switcher in the sidebar.
  showLanguageCard(state.needsLanguage && !inDesktop());
  // S8-R1-12: the sidebar's count when the gateway status is known, the server's otherwise.
  const status = statusState().status;
  const ready = status !== undefined ? readyCount(status).ready : state.providersReady;
  node("welcome-ready").textContent = ready === 1 ? t("welcomeReadyOne") : t("welcomeProvidersReady", { n: ready });
  const keyless = state.keyless;
  const items: (HTMLElement | null)[] = [
    // §5.7 step 4 (joined with S5's hub): the keyless start goes on to Tu carpeta, the project picker on Inicio.
    keyless !== undefined ? choice(t("welcomeKeylessStart", { p: keyless.name }), keylessNote(keyless), () => void finish("#/"), true) : null,
    state.openrouter.connected ? el("li", { className: "row", text: t("welcomeOpenRouterDone") }) : choice(t("welcomeOpenRouter"), undefined, () => void connectOpenRouter()),
    choice(t("welcomeLocalAi"), localNote(state), () => void finish("#/proveedores"), false, ollamaSetup(state)),
    choice(ready > 0 ? t("welcomeDone") : t("welcomeSkip"), undefined, () => void finish()),
  ];
  node("welcome-choices").replaceChildren(...items.filter((item): item is HTMLElement => item !== null));
}

export async function onboardingState(): Promise<OnboardingState | undefined> {
  const result = await planeGet("/app/api/onboarding", adminChecks.onboarding);
  return result.ok ? result.data : undefined;
}

export async function showOnboarding(): Promise<void> {
  const state = await onboardingState();
  if (state !== undefined) render(state);
}

/** The tab is on Inicio (no other page asked for): the only place a first visit is sent from. */
const onHome = (): boolean => {
  const route = window.location.hash;
  return route === "" || route === "#/" || route === "#";
};

/**
 * A first visit (never onboarded, no key yet: a keyless allowance does not count) goes to #/bienvenida once.
 * The route is read again after the state arrives (R2-02): a launched folder that opened meanwhile keeps its
 * project page instead of being sent away from it.
 */
export async function maybeStartOnboarding(): Promise<void> {
  if (!onHome()) return;
  const state = await onboardingState();
  if (state === undefined) return;
  if (!state.onboarded && state.keysReady === 0) {
    if (onHome()) window.location.hash = "#/bienvenida";
    return;
  }
  await maybeOfferSpanish();
}

/**
 * P13 (S8-R2-08): the offer waits while Bienvenida shows (its own language card asks there), and any
 * language chosen in the page meanwhile answers it, so it never covers a choice or asks after one.
 */
let offerPending = false;
let offerPage = "";

function syncOffer(): void {
  node("spanish-offer").hidden = !offerPending || offerPage === "bienvenida";
}

export function placeSpanishOffer(page: string): void {
  offerPage = page;
  syncOffer();
}

function answerOffer(spanish: boolean): void {
  if (!offerPending) return;
  offerPending = false;
  syncOffer();
  if (spanish) setLang("es");
  void saveSettings({ spanishOffered: true });
}

/** English shown only because this launch asked for it (`web --lang en`) is not the user's choice: no offer. */
const englishChosen = (): boolean => lang() === "en" && launchLanguage() === undefined;

async function maybeOfferSpanish(): Promise<void> {
  if (!englishChosen() || !navigator.language.toLowerCase().startsWith("es")) return;
  const settings = await planeGet("/app/api/settings", adminChecks.settings);
  if (!settings.ok || settings.data.spanishOffered || !englishChosen()) return;
  offerPending = true;
  syncOffer();
}

export function initOnboarding(): void {
  for (const [id, route] of [["welcome-create", "#/crear"], ["welcome-agent", "#/cuentas"]] as const) {
    node(id).addEventListener("click", () => void finish(route));
  }
  node("welcome-project").addEventListener("click", async () => {
    await finish("#/");
    if (inDesktop()) node("open-folder").click();
    else requestAnimationFrame(() => node("pick-choose").focus());
  });
  node("welcome-new").addEventListener("click", async () => {
    await finish("#/");
    requestAnimationFrame(() => {
      if (node("new-folder").hidden) node("pick-new").click();
      node("new-name").focus();
    });
  });
  node("welcome-watch").addEventListener("click", () => void saveSettings({ webOnboarded: true }));
  node("welcome-lang").addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    skipLanguage();
  });
  node("welcome-lang-skip").addEventListener("click", skipLanguage);
  onLangChange(() => {
    answerOffer(false);
    if (lastState !== undefined) render(lastState);
  });
  onProvidersChanged(() => {
    if (!node("welcome-h1").closest("[hidden]")) void showOnboarding();
  });
  node("welcome-lang").addEventListener("click", (event) => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>("[data-welcome-lang]");
    if (button?.dataset.welcomeLang === undefined) return;
    // Answered: the onboarding state may still say needsLanguage until the save lands (UI-02).
    languageSkipped = true;
    setLang(button.dataset.welcomeLang);
    node("welcome-lang").hidden = true;
    void showOnboarding();
  });
  node("spanish-yes").addEventListener("click", () => answerOffer(true));
  node("spanish-no").addEventListener("click", () => answerOffer(false));
}
