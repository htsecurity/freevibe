/** Durations and dates in the current language (ported from the dashboard). Pure given a translator. */
import type { Lang, MessageKey } from "./i18n-strings.js";

type Translate = (key: MessageKey, vars?: Readonly<Record<string, string | number>>) => string;

const SECOND_MS = 1000;

export function formatDuration(ms: number, t: Translate): string {
  const total = Math.max(0, Math.ceil(ms / SECOND_MS));
  if (total < 60) return t("unitS", { n: total });
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  if (minutes < 60) return seconds === 0 ? t("unitMOnly", { m: minutes }) : t("unitM", { m: minutes, s: seconds });
  return t("unitH", { h: Math.floor(minutes / 60), m: minutes % 60 });
}

/** What this module reads of a page: `<html lang>`, which i18n.ts keeps current (absent under Node). */
interface PageLike {
  readonly document?: { readonly documentElement?: { readonly lang?: string } };
}

/** The page's language, for callers that pass none (this module also runs in Node tests, without a DOM). */
function pageLang(): Lang {
  return ((globalThis as PageLike).document?.documentElement?.lang ?? "").startsWith("es") ? "es" : "en";
}

/** Seconds with one decimal in the language's own form ("4,5 s" in Spanish, "4.5 s" in English). */
export function formatSeconds(ms: number, lang: Lang = pageLang()): string {
  const number = new Intl.NumberFormat(lang === "es" ? "es-ES" : "en", { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(ms / SECOND_MS);
  return `${number}\u00a0s`;
}

const MINUTE_MS = 60 * SECOND_MS;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
/** Past this many minutes the seconds are left out ("12 min"), as the terminal's span() does. */
const MINUTES_WITH_SECONDS = 10;
const NBSP = "\u00a0";

/** "40 s", "3 min", "2 h 59 min", "2 d 4 h" (the TUI's span(), src/app/views/format.ts). */
function spanText(ms: number): string {
  const two = (big: number, bigUnit: string, small: number, smallUnit: string): string =>
    small > 0 ? `${big}${NBSP}${bigUnit} ${small}${NBSP}${smallUnit}` : `${big}${NBSP}${bigUnit}`;
  if (ms < HOUR_MS) {
    const minutes = Math.floor(ms / MINUTE_MS);
    return two(minutes, "min", minutes < MINUTES_WITH_SECONDS ? Math.floor((ms % MINUTE_MS) / SECOND_MS) : 0, "s");
  }
  if (ms < DAY_MS) return two(Math.floor(ms / HOUR_MS), "h", Math.floor((ms % HOUR_MS) / MINUTE_MS), "min");
  return two(Math.floor(ms / DAY_MS), "d", Math.floor((ms % DAY_MS) / HOUR_MS), "h");
}

/**
 * A time the page shows (S6-R2-05), like the terminal's elapsed(): one decimal under a minute with the
 * language's separator ("0,4 s" / "0.4 s"), then "2 min 5 s", "2 h 59 min", "2 d 4 h".
 */
export function formatElapsed(ms: number, lang: Lang): string {
  const safe = Math.max(0, Math.round(ms));
  if (safe >= MINUTE_MS) return spanText(safe);
  const seconds = new Intl.NumberFormat(lang === "es" ? "es-ES" : "en-GB", { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(safe / SECOND_MS);
  return `${seconds}${NBSP}s`;
}

export function formatDay(iso: string, lang: Lang): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) return iso;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  try {
    return new Intl.DateTimeFormat(lang === "es" ? "es-ES" : "en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(date);
  } catch {
    return iso;
  }
}
