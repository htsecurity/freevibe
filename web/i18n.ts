/**
 * The page language (P80, P86, D28): es-ES first. The choice is kept in this browser
 * (`localStorage["freevibe.lang"]`) and, with an app session, saved to `config.lang` so the TUI and `-p`
 * follow it; without one the panel follows freevibe's language from `/meta`, then the browser's.
 * `freevibe web --lang es|en` puts `lang=` in the launch URL: this tab shows that language first
 * (this tab's session store, `freevibe.launchLang`, so a reload keeps it; kept in memory too, so a browser
 * that blocks site storage still shows it for this page load) and saves nothing; picking a language here ends it. Switching re-renders every text without a reload: static markup through `data-i18n*`,
 * runtime text through stored I18N parts, and everything else through `onLangChange` listeners.
 */
import { hasAppSession, planePut } from "./api.js";
import { docTitleOf } from "./doc-title.js";
import { checks } from "./envelope.js";
import { formatDuration, formatElapsed } from "./format.js";
import { isMessageKey, translate, type Lang, type MessageKey } from "./i18n-strings.js";
import type { Part, PartVar } from "./sse.js";
import { launchQueryLang } from "./route-parse.js";
import { sessionGet, sessionRemove, sessionSet, storageGet, storageSet } from "./storage.js";

export const LANG_KEY = "freevibe.lang";
export const LAUNCH_LANG_KEY = "freevibe.launchLang";

let current: Lang = "es";
let providerName: (id: string) => string = (id) => id;
const listeners: (() => void)[] = [];
const savedListeners: ((saved: boolean) => void)[] = [];

export function lang(): Lang {
  return current;
}

function storedLang(): Lang | undefined {
  const value = storageGet(LANG_KEY);
  return value === "es" || value === "en" ? value : undefined;
}

/** This page load's launch language, for a browser whose session store throws (blocked site storage). */
let launchInMemory: Lang | undefined;

/**
 * This tab's launch language (`freevibe web --lang`), if any: the session store, else this page load's copy.
 * While it is set the language was not the user's own choice, so nothing may treat it as one (onboarding).
 */
export function launchLanguage(): Lang | undefined {
  const value = sessionGet(LAUNCH_LANG_KEY);
  return value === "es" || value === "en" ? value : launchInMemory;
}

function endLaunchLang(): void {
  launchInMemory = undefined;
  sessionRemove(LAUNCH_LANG_KEY);
}

/** Reads `lang=` from the page's query before boot drops it: keeps it for this tab, or clears an old one. */
export function noteLaunchLang(search: string): void {
  const found = launchQueryLang(search);
  if (found.kind === "set") {
    launchInMemory = found.lang;
    sessionSet(LAUNCH_LANG_KEY, found.lang);
  } else if (found.kind === "clear") endLaunchLang();
}

function browserLang(): Lang {
  const languages = navigator.languages.length > 0 ? navigator.languages : [navigator.language];
  return String(languages[0] ?? "es").toLowerCase().startsWith("en") ? "en" : "es";
}

/** Picks the language at boot: this launch's, this browser's choice, then freevibe's (`/meta`), then the browser's. */
export function initLang(fromServer?: Lang): void {
  current = launchLanguage() ?? storedLang() ?? fromServer ?? browserLang();
}

export function t(key: MessageKey, vars?: Readonly<Record<string, string | number>>): string {
  return translate(current, key, vars);
}

/** The provider names the status knows, for `{provider}` variables. */
export function setProviderNames(lookup: (id: string) => string): void {
  providerName = lookup;
}

function resolveVars(vars: Readonly<Record<string, PartVar>> | undefined): Record<string, string | number> | undefined {
  if (vars === undefined) return undefined;
  const out: Record<string, string | number> = {};
  for (const [name, value] of Object.entries(vars)) {
    if (typeof value === "string" || typeof value === "number") out[name] = value;
    else if ("durationMs" in value) out[name] = formatDuration(value.durationMs, t);
    else if ("elapsedMs" in value) out[name] = formatElapsed(value.elapsedMs, current);
    else out[name] = providerName(value.provider);
  }
  return out;
}

export function part(key: MessageKey, vars?: Readonly<Record<string, PartVar>>): Part {
  return vars ? [key, vars] : [key];
}

export function partsText(parts: readonly Part[], separator = ", "): string {
  return parts.map(([key, vars]) => t(key, resolveVars(vars))).join(separator);
}

/** Sets text built from I18N parts and remembers them, so a language switch re-renders it. */
export function setLocalText(node: HTMLElement, parts: readonly Part[], separator = ", "): void {
  node.dataset.i18nParts = JSON.stringify(parts);
  node.dataset.i18nSep = separator;
  node.textContent = partsText(parts, separator);
}

export function clearLocalText(node: HTMLElement): void {
  delete node.dataset.i18nParts;
  delete node.dataset.i18nSep;
  node.textContent = "";
}

/** Stored parts are our own JSON, but are checked like any other DOM-held value. */
function readParts(raw: string | undefined): Part[] {
  let data: unknown;
  try {
    data = JSON.parse(raw ?? "[]");
  } catch {
    return [];
  }
  if (!Array.isArray(data)) return [];
  return data.flatMap((entry: unknown): Part[] => {
    if (!Array.isArray(entry) || typeof entry[0] !== "string" || !isMessageKey(entry[0])) return [];
    const vars: unknown = entry[1];
    return typeof vars === "object" && vars !== null ? [[entry[0], vars as Record<string, PartVar>]] : [[entry[0]]];
  });
}

/** Re-renders every text built from I18N parts (a language switch, or provider names that just arrived). */
export function refreshLocalText(): void {
  for (const node of document.querySelectorAll<HTMLElement>("[data-i18n-parts]")) {
    const text = partsText(readParts(node.dataset.i18nParts), node.dataset.i18nSep ?? ", ");
    if (node.textContent !== text) node.textContent = text;
  }
}

function keyText(key: string | undefined): string | undefined {
  return key !== undefined && isMessageKey(key) ? t(key) : undefined;
}

/** Static markup: `data-i18n` (text), `data-i18n-aria` (aria-label), `data-i18n-ph` (placeholder). */
let docTitlePart: () => string | undefined = () => undefined;
let desktopVersion: string | undefined;

export function setDesktopVersion(version: string): void {
  if (document.documentElement.dataset.desktop !== "true" || desktopVersion === version ||
    !/^\d+\.\d+\.\d+$/u.test(version)) return;
  desktopVersion = version;
  renderDocTitle();
}

/** The tab's title (a2#9): the current page's name, then the product; the router says what the page is. */
export function renderDocTitle(): void {
  const badge = document.documentElement.dataset.guardAlerts;
  document.title = (badge ? "(" + badge + ") " : "") + docTitleOf(docTitlePart(), t("docTitle"), desktopVersion);
}

/** `part` names the page on show; it is read again on every language change. */
export function setDocTitlePart(part: () => string | undefined): void {
  docTitlePart = part;
  renderDocTitle();
}

export function applyStaticText(root: ParentNode = document): void {
  document.documentElement.lang = current === "es" ? "es-ES" : "en";
  renderDocTitle();
  for (const node of root.querySelectorAll<HTMLElement>("[data-i18n]")) {
    const text = keyText(node.dataset.i18n);
    if (text !== undefined) node.textContent = text;
  }
  for (const node of root.querySelectorAll<HTMLElement>("[data-i18n-aria]")) {
    const text = keyText(node.dataset.i18nAria);
    if (text !== undefined) node.setAttribute("aria-label", text);
  }
  for (const node of root.querySelectorAll<HTMLElement>("[data-i18n-ph]")) {
    const text = keyText(node.dataset.i18nPh);
    if (text !== undefined) node.setAttribute("placeholder", text);
  }
  for (const button of root.querySelectorAll<HTMLElement>("[data-lang]")) button.setAttribute("aria-pressed", String(button.dataset.lang === current));
}

export function onLangChange(listener: () => void): void {
  listeners.push(listener);
}

/** Told whether a switch was saved as freevibe's language (`false`: only this browser changed). */
export function onLangSaved(listener: (saved: boolean) => void): void {
  savedListeners.push(listener);
}

function notifySaved(saved: boolean): void {
  for (const listener of savedListeners) listener(saved);
}

function switchTo(value: Lang): void {
  current = value;
  applyStaticText();
  refreshLocalText();
  for (const listener of listeners) listener();
}

/**
 * The language picked here (ES/EN buttons, Ajustes › General): kept in this browser and, with an app
 * session, saved as freevibe's language (`PUT /app/api/settings`, P80). The page switches at once; a
 * failed save leaves the server's language as it was, says so through `onLangSaved` (S4-R2-05), and the
 * next switch tries again.
 */
export function setLang(value: string | undefined): void {
  if (value !== "es" && value !== "en") return;
  endLaunchLang();
  storageSet(LANG_KEY, value);
  switchTo(value);
  if (!hasAppSession()) return;
  planePut("/app/api/settings", { lang: value }, checks.any).then(
    (result) => notifySaved(result.ok),
    () => notifySaved(false),
  );
}

/** freevibe's own language (`/meta`), followed only while neither this launch nor this browser chose one. */
export function adoptServerLang(value: Lang): void {
  if (launchLanguage() === undefined && storedLang() === undefined && value !== current) switchTo(value);
}

/** Localized text from the wire (`{es, en}`), in the current language. */
export function localized(value: { readonly es?: string; readonly en?: string } | undefined): string {
  if (value === undefined) return "";
  return (current === "es" ? value.es : value.en) || value.en || value.es || "";
}
