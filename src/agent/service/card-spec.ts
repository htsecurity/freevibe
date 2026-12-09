/**
 * Prompts as data (web spec §1.5, D7): the CardSpec the shared builders (cards.ts) return and both clients
 * render. Every user-facing string is a `Localized` pair; the client picks the language (D28). Pure: no
 * TUI imports and no process-wide language.
 */
import type { Localized } from "../../catalog/schema.js";

export type { Localized } from "../../catalog/schema.js";

export interface CardOption {
  readonly value: string;
  readonly label: Localized;
  readonly detail?: Localized;
  readonly tone?: "normal" | "danger";
  /** deny-tell, tell: the note the AI gets with the answer. */
  readonly note?: { readonly prompt: Localized; readonly required: boolean };
  /** e.g. the folder name on "create". */
  readonly field?: { readonly kind: "text"; readonly label: Localized; readonly maxLength: number };
  /** F17: refused until this client was served the whole diff. */
  readonly requires?: "full-diff";
}

export interface CardSpec {
  readonly title: Localized;
  readonly body: readonly Localized[];
  readonly tone: "normal" | "careful" | "danger";
  readonly options: readonly CardOption[];
  /** Preselected (the TUI's initialIndex). */
  readonly defaultValue: string;
  /** Esc, abort, close and the orphan ceiling. */
  readonly cancelValue: string;
  /** Set (> 0) on a guarded card: keys are ignored this long after it opens. */
  readonly keyGuardMs: number;
  /** https, server-built; never resolve the card. */
  readonly links?: readonly { readonly label: Localized; readonly url: string }[];
}

/** A value to fill into a template: the same text in both languages, a number, or a pair. */
export type FillValue = string | number | Localized;

const LOCALES: Readonly<Record<keyof Localized, string>> = { en: "en-GB", es: "es-ES" };

/** A whole number as each language writes it (1.234 in es, 1,234 in en), as the TUI's count() does. */
export function formatCount(value: number, lang: keyof Localized): string {
  return new Intl.NumberFormat(LOCALES[lang], { useGrouping: "always", maximumFractionDigits: 0 }).format(Math.round(value));
}

function valueIn(value: FillValue, lang: keyof Localized): string {
  if (typeof value === "number") return formatCount(value, lang);
  return typeof value === "string" ? value : value[lang];
}

/** Fills `{name}` placeholders in both languages; an unknown name stays as written. */
export function fill(template: Localized, values: Readonly<Record<string, FillValue>>): Localized {
  const one = (lang: keyof Localized): string =>
    template[lang].replace(/\{(\w+)\}/gu, (whole, name: string) => {
      const value = values[name];
      return value === undefined ? whole : valueIn(value, lang);
    });
  return { en: one("en"), es: one("es") };
}

/** The same text in both languages (a name, a path, a number already formatted). */
export const same = (text: string): Localized => ({ en: text, es: text });

/** Joins pairs language by language. */
export function joinLocalized(parts: readonly Localized[], separator: Localized | string = ""): Localized {
  const sep = typeof separator === "string" ? same(separator) : separator;
  return { en: parts.map((part) => part.en).join(sep.en), es: parts.map((part) => part.es).join(sep.es) };
}
