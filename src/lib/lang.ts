import { execFileSync } from "node:child_process";
import type { Localized } from "../catalog/schema.js";

export type Lang = "es" | "en";

let current: Lang = "en";
// True when the language came from the user (flag, FREEVIBE_LANG, saved config or /idioma), not the system.
let explicit = true;

export interface DetectOptions {
  readonly flag?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly saved?: Lang;
  /** System preference read after LANG/LC_* (macOS AppleLanguages / AppleLocale by default). */
  readonly system?: () => Lang | undefined;
}

/** "es…" is es, "en…" is en, in any case; anything else is no language. */
export function langOf(candidate: string | undefined): Lang | undefined {
  const lower = candidate?.toLowerCase() ?? "";
  if (lower.startsWith("es")) return "es";
  if (lower.startsWith("en")) return "en";
  return undefined;
}

/**
 * Picks the interface language: --lang flag, FREEVIBE_LANG, the saved config, then the
 * system locale (LC_ALL, LC_MESSAGES, LANG, the macOS preference, Intl). `explicit` says the user chose it.
 */
export function detectLangSource(options: DetectOptions = {}): { readonly lang: Lang; readonly explicit: boolean } {
  const env = options.env ?? process.env;
  for (const candidate of [options.flag, env.FREEVIBE_LANG, options.saved]) {
    const lang = langOf(candidate);
    if (lang) return { lang, explicit: true };
  }
  const system = [
    () => langOf(env.LC_ALL),
    () => langOf(env.LC_MESSAGES),
    () => langOf(env.LANG),
    options.system ?? (() => macSystemLang()),
    () => langOf(Intl.DateTimeFormat().resolvedOptions().locale),
  ];
  for (const read of system) {
    const lang = read();
    if (lang) return { lang, explicit: false };
  }
  return { lang: "en", explicit: false };
}

export function detectLang(options: DetectOptions = {}): Lang {
  return detectLangSource(options).lang;
}

export interface MacLocalePrefs {
  readonly languages: readonly string[];
  readonly locale?: string;
}

/** Language tags from `defaults read -g AppleLanguages`, e.g. `("en-US", "es-ES")`. */
export function parseAppleLanguages(output: string): string[] {
  return output.replace(/[()",]/gu, " ").split(/\s+/u).filter((token) => /^[a-z]{2,3}(?:[-_][a-z0-9]+)*$/iu.test(token));
}

/** Reads AppleLanguages and AppleLocale; any failure (no `defaults`, timeout) just leaves the value out. */
export function readMacLocalePrefs(run: (key: string) => string): MacLocalePrefs {
  const read = (key: string): string | undefined => {
    try {
      return run(key).trim() || undefined;
    } catch {
      return undefined;
    }
  };
  const languages = parseAppleLanguages(read("AppleLanguages") ?? "");
  const locale = read("AppleLocale");
  return locale === undefined ? { languages } : { languages, locale };
}

/** A Spanish region (`rg=es…` or `xx_ES`) means Spanish; otherwise the first preferred language, then the locale. */
export function langFromMacPrefs(prefs: MacLocalePrefs): Lang | undefined {
  const locale = prefs.locale?.toLowerCase() ?? "";
  const region = /[@;]rg=([a-z]{2})/u.exec(locale)?.[1] ?? /^[a-z]{2,3}_([a-z]{2})(?![a-z])/u.exec(locale)?.[1];
  if (region === "es") return "es";
  return langOf(prefs.languages[0]) ?? langOf(locale);
}

const DEFAULTS_TIMEOUT_MS = 1_000;
let macCache: { readonly lang: Lang | undefined } | undefined;

function runDefaults(key: string): string {
  return execFileSync("/usr/bin/defaults", ["read", "-g", key], { encoding: "utf8", timeout: DEFAULTS_TIMEOUT_MS, stdio: ["ignore", "pipe", "ignore"] });
}

/** The macOS language preference, read once per process; undefined elsewhere or when unreadable. */
export function macSystemLang(platform: NodeJS.Platform = process.platform): Lang | undefined {
  if (platform !== "darwin") return undefined;
  macCache ??= { lang: langFromMacPrefs(readMacLocalePrefs(runDefaults)) };
  return macCache.lang;
}

/** Words that are Spanish and almost never appear in English coding prompts. */
const SPANISH_STRONG = new Set([
  "que", "qué", "quiero", "para", "los", "las", "una", "por", "porque", "como", "cómo", "está", "esta", "este", "pero",
  "más", "hacer", "haz", "puedes", "necesito", "tengo", "programar", "hola", "gracias", "también", "dónde", "cuando",
  "cuál", "añade", "crea", "arregla", "usar", "utilizar", "toda", "gastar", "mejor", "mejores", "falla", "ahora",
  "archivo", "código", "botón", "borrar",
]);
/** Short Spanish words that also show up in English prompts (todo, es/en locales, el, un-...): support only. */
const SPANISH_WEAK = new Set(["el", "un", "y", "es", "en", "mi", "tu", "su", "sin", "sobre", "del", "todo", "modelos", "con"]);
const SPANISH_MARKS = /[ñ¿¡áéíóú]/u;

/** A cheap guess that a prompt is Spanish prose: two signals, at least one of them unambiguous. */
export function looksSpanish(text: string): boolean {
  const lower = text.toLowerCase();
  const words = new Set(lower.match(/[\p{L}]+/gu) ?? []);
  if (words.size < 3) return false;
  const strong = [...words].filter((word) => SPANISH_STRONG.has(word)).length + (SPANISH_MARKS.test(lower) ? 1 : 0);
  const weak = [...words].filter((word) => SPANISH_WEAK.has(word)).length;
  return strong >= 1 && strong + weak >= 2;
}

/** Offer "/idioma es" when the interface is English and the prompt is Spanish prose. */
export function shouldOfferSpanish(text: string): boolean {
  return current === "en" && looksSpanish(text);
}

export function setLang(lang: Lang, chosen = true): void {
  current = lang;
  explicit = chosen;
}

export function getLang(): Lang {
  return current;
}

export function isLangExplicit(): boolean {
  return explicit;
}

/** Translates an inline { en, es } pair (or a catalog Localized value). */
export function tr(text: Localized): string {
  return text[current];
}
