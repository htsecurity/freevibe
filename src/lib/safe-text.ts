import type { Localized } from "../catalog/schema.js";
import { tr } from "./lang.js";

declare const safeTextBrand: unique symbol;

/**
 * Text that is safe to write to the user's terminal: it holds no escape sequences or control
 * characters except the ones freevibe itself added (theme colours, cursor moves). Every
 * `Screen` method accepts only SafeText, so a raw string from a model, a file, a command or
 * the network is a compile error until it has passed one of the sanitizers in sanitize.ts.
 */
export type SafeText = string & { readonly [safeTextBrand]: true };

/**
 * Marks a string as safe without checking it. Only these files may call it (a test enforces
 * the list): src/lib/safe-text.ts, src/lib/sanitize.ts and src/tui/theme.ts.
 */
export function trustAsSafeText(text: string): SafeText {
  return text as SafeText;
}

/** One of freevibe's own static `{ en, es }` strings, in the current interface language. */
export function ui(text: Localized): SafeText {
  return trustAsSafeText(tr(text));
}

/**
 * Fills `{name}` placeholders in one of freevibe's own strings. Values must already be
 * SafeText (or numbers), so untrusted text cannot sneak in through a placeholder.
 */
export function uiFormat(text: Localized, values: Readonly<Record<string, SafeText | number>>): SafeText {
  const filled = tr(text).replace(/\{(\w+)\}/g, (whole, name: string) => {
    const value = values[name];
    return value === undefined ? whole : String(value);
  });
  return trustAsSafeText(filled);
}

/** Joins safe parts; the separator is safe too, so the result stays safe. */
export function joinSafe(parts: readonly SafeText[], separator: SafeText = trustAsSafeText("")): SafeText {
  return trustAsSafeText(parts.join(separator));
}

/** A number formatted for the current language (1.234 in es, 1,234 in en) is always safe. */
export function safeNumber(value: number, options?: Intl.NumberFormatOptions): SafeText {
  return trustAsSafeText(new Intl.NumberFormat(tr({ en: "en-GB", es: "es-ES" }), options).format(value));
}

export const EMPTY_SAFE: SafeText = trustAsSafeText("");
