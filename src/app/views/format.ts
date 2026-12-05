import type { Localized, Provider, Quota } from "../../catalog/schema.js";
import type { FailureKind } from "../../gateway/retry.js";
import type { AnswerOrigin } from "../../agent/types.js";
import { tr } from "../../lib/lang.js";
import { joinSafe, safeNumber, ui, uiFormat, type SafeText } from "../../lib/safe-text.js";
import { safeLabel } from "../../lib/sanitize.js";
import { spaces, type Theme } from "../../tui/theme.js";
import { textWidth } from "../../tui/width.js";
import { truncateCells, wrapText } from "../../tui/wrap.js";
import { clockTime, DAY_MS, HOUR_MS, MINUTE_MS, SECOND_MS } from "../../usage/reset-time.js";
import type { Meter, PrivacyClass, ProviderState, ProviderUsage, QuotaUnit, QuotaWindow } from "../../usage/types.js";

/**
 * Shared formatting for the app's views (spec §7, §8.3, §8.4). Every view is a pure function of its
 * data plus a ViewContext: nothing here reads the clock, the environment or a stream. Untrusted text
 * (provider and model names, paths, catalog text) becomes SafeText only through safeLabel here.
 */

export interface ViewContext {
  readonly theme: Theme;
  /** Cells available per line: the live region pre-wraps to `columns − 1`, so callers pass that. */
  readonly width: number;
  /** Epoch ms, for relative times ("en 3 min"). */
  readonly now: number;
  /** The user's IANA zone: every clock time on screen is local time (§8.4 rule 5). */
  readonly timeZone: string;
}

/** Longest provider name, model id or path piece shown on one line. */
export const MAX_NAME = 60;
export const MAX_MODEL = 80;
export const MAX_PATH = 200;
/** Catalog or runtime text (a reason, a tool summary). */
export const MAX_TEXT = 300;

export const SEP = (): SafeText => ui({ en: " · ", es: " · " });
export const SPACE = (): SafeText => ui({ en: " ", es: " " });
export const INDENT = (): SafeText => ui({ en: "   ", es: "   " });

/** One bounded line of untrusted text. */
export function label(text: string, max: number = MAX_NAME): SafeText {
  return safeLabel(text, max);
}

/** A runtime `{en, es}` pair (catalog text, classifier reasons, tool summaries): sanitized, never ui(). */
export function localized(text: Localized, max: number = MAX_TEXT): SafeText {
  return safeLabel(tr(text), max);
}

/** An integer in the interface language, always grouped (1.353 in es, 1,353 in en). */
export function count(value: number): SafeText {
  return safeNumber(Math.round(value), { useGrouping: "always", maximumFractionDigits: 0 });
}

/** freevibe's own count: always carries `*` (§8.4 rule 3). */
export function ownCount(value: number): SafeText {
  return joinSafe([count(value), ui({ en: "*", es: "*" })]);
}

/** An estimate: always carries `~` (§8.4 rule 4). */
export function estimate(value: number): SafeText {
  return joinSafe([ui({ en: "~", es: "~" }), compact(value)]);
}

/** Unknown is `?`, never 0 (§8.4 rule 4). */
export function unknownMark(): SafeText {
  return ui({ en: "?", es: "?" });
}

/** 3,1k / 41k / 1,2M for token counts. */
export function compact(value: number): SafeText {
  if (value < 1_000) return count(value);
  if (value < 1_000_000) return joinSafe([safeNumber(value / 1_000, { maximumFractionDigits: value < 10_000 ? 1 : 0 }), ui({ en: "k", es: "k" })]);
  return joinSafe([safeNumber(value / 1_000_000, { maximumFractionDigits: 1 }), ui({ en: "M", es: "M" })]);
}

/** "HH:MM" in a zone. */
export function clock(ms: number, timeZone: string): SafeText {
  return safeLabel(clockTime(ms, timeZone), 5);
}

/** "9,8 s" (one decimal under a minute), then "2 min 5 s", "2 h 59 min". */
export function elapsed(ms: number): SafeText {
  const safe = Math.max(0, ms);
  if (safe < MINUTE_MS) return uiFormat({ en: "{n} s", es: "{n} s" }, { n: safeNumber(safe / SECOND_MS, { maximumFractionDigits: 1 }) });
  return span(safe);
}

/** A whole duration: "40 s", "3 min", "2 h 59 min", "2 d 4 h". */
export function span(ms: number): SafeText {
  const safe = Math.max(0, Math.round(ms));
  if (safe < MINUTE_MS) return uiFormat({ en: "{n} s", es: "{n} s" }, { n: Math.ceil(safe / SECOND_MS) });
  if (safe < HOUR_MS) {
    const seconds = Math.floor((safe % MINUTE_MS) / SECOND_MS);
    const minutes = Math.floor(safe / MINUTE_MS);
    return seconds > 0 && minutes < 10 ? uiFormat({ en: "{m} min {s} s", es: "{m} min {s} s" }, { m: minutes, s: seconds }) : uiFormat({ en: "{m} min", es: "{m} min" }, { m: minutes });
  }
  if (safe < DAY_MS) {
    const minutes = Math.floor((safe % HOUR_MS) / MINUTE_MS);
    const hours = Math.floor(safe / HOUR_MS);
    return minutes > 0 ? uiFormat({ en: "{h} h {m} min", es: "{h} h {m} min" }, { h: hours, m: minutes }) : uiFormat({ en: "{h} h", es: "{h} h" }, { h: hours });
  }
  const hours = Math.floor((safe % DAY_MS) / HOUR_MS);
  const days = Math.floor(safe / DAY_MS);
  return hours > 0 ? uiFormat({ en: "{d} d {h} h", es: "{d} d {h} h" }, { d: days, h: hours }) : uiFormat({ en: "{d} d", es: "{d} d" }, { d: days });
}

/**
 * `provider › served model`. Rule 8: the served model is shown; when it is unknown the requested
 * model is shown with a dim "(pedido)", so an alias never reads as the model that answered.
 */
export function originLabel(origin: AnswerOrigin, theme: Theme): SafeText {
  const provider = label(origin.provider);
  const arrow = theme.glyph.prompt;
  if (origin.served !== undefined) return joinSafe([provider, SPACE(), arrow, SPACE(), label(origin.served, MAX_MODEL)]);
  return joinSafe([provider, SPACE(), arrow, SPACE(), label(origin.model, MAX_MODEL), SPACE(), theme.style.dim(ui({ en: "(requested)", es: "(pedido)" }))]);
}

/** The privacy badge (§7.9 table). `long` is the answer tag's wording (§7.2). */
export function privacyBadge(privacy: PrivacyClass, theme: Theme, long = false): SafeText {
  switch (privacy) {
    case "yes":
      return theme.style.yellow(long ? ui({ en: "! may train on your data", es: "! puede entrenar con tus datos" }) : ui({ en: "! may train", es: "! puede entrenar" }));
    case "unknown":
      return theme.style.yellow(ui({ en: "privacy unconfirmed", es: "privacidad sin confirmar" }));
    case "opt-out":
      return theme.style.yellow(ui({ en: "trains unless you opt out", es: "entrena salvo que lo desactives" }));
    case "no":
      return theme.style.green(ui({ en: "doesn't train (per its policy)", es: "no entrena (según su política)" }));
    case "local":
      return theme.style.green(ui({ en: "local", es: "local" }));
    case "leaves-machine":
      return theme.style.yellow(ui({ en: "Ollama Cloud: leaves your computer", es: "Ollama Cloud: sale de tu ordenador" }));
    default:
      return unreachable(privacy);
  }
}

/** Worse privacy: from a class that does not train to one that may (§6.7 highlight). */
export function privacyRank(privacy: PrivacyClass): number {
  switch (privacy) {
    case "local":
      return 0;
    case "no":
      return 1;
    case "leaves-machine":
      return 2;
    case "opt-out":
      return 3;
    case "unknown":
      return 4;
    case "yes":
      return 5;
    default:
      return unreachable(privacy);
  }
}

/** ` ▍Title` header of a card or panel (§7.2, §7.3, §7.7), wrapped under the title when narrow. */
export function heading(title: SafeText, ctx: Pick<ViewContext, "theme" | "width">): SafeText[] {
  const { theme } = ctx;
  const head = joinSafe([SPACE(), theme.style.accent(theme.glyph.mark)]);
  const room = Math.max(1, ctx.width - textWidth(head));
  return wrapText(theme.style.bold(title), room).map((row, index) => joinSafe([index === 0 ? head : spaces(textWidth(head)), row]));
}

/** Wraps `text` to the width with every row indented (cards and panels). */
export function indented(text: SafeText, ctx: ViewContext, indent: SafeText = INDENT()): SafeText[] {
  const room = Math.max(1, ctx.width - textWidth(indent));
  return wrapText(text, room).map((row) => joinSafe([indent, row]));
}

/** `label  value` rows with the label column padded (welcome header, status panel). */
export function labelled(name: SafeText, value: SafeText, nameWidth: number, ctx: ViewContext): SafeText[] {
  const pad = Math.max(0, nameWidth - textWidth(name));
  const head = joinSafe([INDENT(), name, spaces(pad + 1)]);
  const room = Math.max(1, ctx.width - textWidth(head));
  const rows = wrapText(value, room);
  const hang = spaces(textWidth(head));
  return rows.map((row, index) => joinSafe([index === 0 ? head : hang, row]));
}

/** Joins with ` · `, skipping empty parts. */
export function dotted(parts: readonly (SafeText | undefined)[]): SafeText {
  return joinSafe(parts.flatMap((part) => (part !== undefined && part.length > 0 ? [part] : [])), SEP());
}

/** Cuts one line to the width (never used on permission prompt content, §7.4). */
export function fit(line: SafeText, ctx: ViewContext): SafeText {
  return truncateCells(line, ctx.width, ctx.theme);
}

/** For exhaustive switches: a new union member is a compile error here. */
export function unreachable(value: never): never {
  throw new Error(`unhandled case: ${JSON.stringify(value)}`);
}

/* ───────────────────────── Usage numbers (§8.4: the one place they are formatted) ───────────────────────── */

/** The catalog quota a meter counts against (live-only meters have none). */
export function quotaOf(provider: Pick<Provider, "quotas"> | undefined, meter: Pick<Meter, "quotaId">): Quota | undefined {
  return provider?.quotas.find((quota) => quota.id === meter.quotaId);
}

export function unitLabel(unit: QuotaUnit): SafeText {
  switch (unit) {
    case "requests":
      return ui({ en: "req.", es: "pet." });
    case "tokens":
      return ui({ en: "tokens", es: "tokens" });
    case "input-tokens":
      return ui({ en: "input tokens", es: "tokens de entrada" });
    case "output-tokens":
      return ui({ en: "output tokens", es: "tokens de salida" });
    case "neurons":
      return ui({ en: "neurons", es: "neuronas" });
    case "calls":
      return ui({ en: "calls", es: "llamadas" });
    default:
      return unreachable(unit);
  }
}

export function windowLabel(window: QuotaWindow): SafeText {
  switch (window) {
    case "minute":
      return ui({ en: "/min", es: "/min" });
    case "hour":
      return ui({ en: "/hour", es: "/hora" });
    case "day":
      return ui({ en: "/day", es: "/día" });
    case "month":
      return ui({ en: "/month", es: "/mes" });
    default:
      return unreachable(window);
  }
}

/** X: a live value as the provider sent it, else our own count with `*` (and `~` when estimated). */
export function usedText(meter: Pick<Meter, "used" | "usedBasis">): SafeText {
  switch (meter.usedBasis) {
    case "live":
      return count(meter.used);
    case "freevibe-only":
      return ownCount(meter.used);
    case "estimate":
      return joinSafe([estimate(meter.used), ui({ en: "*", es: "*" })]);
    default:
      return unreachable(meter.usedBasis);
  }
}

/** A published limit alone, for a provider with no key yet: `10.000 neuronas/día`. */
export function limitOnlyText(meter: Pick<Meter, "limit" | "unit" | "window">): SafeText | undefined {
  if (meter.limit === undefined) return undefined;
  return joinSafe([count(meter.limit), SPACE(), unitLabel(meter.unit), windowLabel(meter.window)]);
}

/** Who else spends a shared quota (§8.4 rule 3 names the scope). */
export function sharedText(meter: Pick<Meter, "sharedScope">, quota: Quota | undefined): SafeText | undefined {
  if (!meter.sharedScope) return undefined;
  const scope = quota?.scope;
  switch (scope) {
    case "ip":
      return ui({ en: "shared with your network", es: "compartido con tu red" });
    case "account":
      return ui({ en: "shared with your account", es: "compartido con tu cuenta" });
    case "organization":
      return ui({ en: "shared with your organisation", es: "compartido con tu organización" });
    case "project":
      return ui({ en: "shared with your project", es: "compartido con tu proyecto" });
    case "key":
    case undefined:
      return ui({ en: "shared with other apps", es: "compartido con otras apps" });
    default:
      return unreachable(scope);
  }
}

/**
 * "41* of 200 req./hour", "412 of 1.000 req./day (live 10:40)", "87* req./day". A fraction appears only
 * when the view model has a limit (S6 decided it may be shown, rule 1); "quedan N" only from a live
 * `remaining` (rule 2); every own count carries `*` (rule 3), every estimate `~` (rule 4).
 */
export function meterText(meter: Meter, ctx: ViewContext, quota?: Quota, withShared = true): SafeText {
  const amount = meter.limit !== undefined ? joinSafe([usedText(meter), ui({ en: "/", es: "/" }), count(meter.limit)]) : usedText(meter);
  const main = joinSafe([amount, SPACE(), unitLabel(meter.unit), windowLabel(meter.window)]);
  const live = meter.observedAt !== undefined && (meter.usedBasis === "live" || meter.limitBasis === "live")
    ? uiFormat({ en: "(live {t})", es: "(en vivo {t})" }, { t: clock(meter.observedAt, ctx.timeZone) })
    : undefined;
  const left = meter.remaining !== undefined ? uiFormat({ en: "{n} left", es: "quedan {n}" }, { n: count(meter.remaining) }) : undefined;
  const head = live ? joinSafe([main, SPACE(), live]) : main;
  return dotted([head, left, withShared ? sharedText(meter, quota) : undefined]);
}

function calendarZone(quota: Quota | undefined): SafeText | undefined {
  if (quota?.reset.kind !== "calendar") return undefined;
  return quota.reset.timeZone === "UTC"
    ? ui({ en: "midnight UTC", es: "medianoche UTC" })
    : ui({ en: "midnight in California", es: "medianoche en California" });
}

/** Rule 5: every reset names its source, in local time with the provider's rule alongside. */
export function resetText(meter: Pick<Meter, "resetsAt" | "resetBasis">, ctx: ViewContext, quota?: Quota): SafeText {
  const at = meter.resetsAt;
  if (at === undefined) {
    if (quota?.reset.kind === "rolling") return ui({ en: "rolling window (docs)", es: "ventana móvil (documentación)" });
    return ui({ en: "not published", es: "no publicado" });
  }
  const time = clock(at, ctx.timeZone);
  switch (meter.resetBasis) {
    case "header":
      return uiFormat({ en: "{t} (header)", es: "{t} (cabecera)" }, { t: time });
    case "body":
      return uiFormat({ en: "{t} (provider's error)", es: "{t} (error del proveedor)" }, { t: time });
    case "catalog-calendar": {
      const zone = calendarZone(quota);
      return zone
        ? uiFormat({ en: "{t} ({z}, docs)", es: "{t} ({z}, documentación)" }, { t: time, z: zone })
        : uiFormat({ en: "{t} (docs)", es: "{t} (documentación)" }, { t: time });
    }
    case undefined:
      return uiFormat({ en: "{t} (source unknown)", es: "{t} (fuente desconocida)" }, { t: time });
    default:
      return unreachable(meter.resetBasis);
  }
}

/** Rule 6: our own pause ("en pausa hasta") and the provider's reset ("agotado, vuelve") never mix. */
export function stateText(state: ProviderState, ctx: ViewContext): SafeText {
  const { theme } = ctx;
  switch (state.kind) {
    case "ready":
      return theme.style.green(ui({ en: "ready", es: "listo" }));
    case "no-key":
      return theme.style.dim(ui({ en: "no key", es: "sin clave" }));
    case "not-running":
      return theme.style.yellow(ui({ en: "not running", es: "no está abierto" }));
    case "disabled":
      return theme.style.dim(ui({ en: "disabled", es: "desactivado" }));
    case "no-local-model":
      return theme.style.yellow(ui({ en: "no local model", es: "sin modelo local" }));
    case "attention":
      return theme.style.yellow(attentionText(state.reason));
    case "resting":
      return theme.style.yellow(uiFormat({ en: "paused until {t} ({r})", es: "en pausa hasta {t} ({r})" }, { t: clock(state.until, ctx.timeZone), r: failureText(state.reason) }));
    case "exhausted":
      return theme.style.red(
        state.resetsAt !== undefined
          ? uiFormat({ en: "used up, back at {t}", es: "agotado, vuelve a las {t}" }, { t: clock(state.resetsAt, ctx.timeZone) })
          : ui({ en: "used up, return time not published", es: "agotado, sin hora de vuelta publicada" }),
      );
    default:
      return unreachable(state);
  }
}

function attentionText(reason: Extract<ProviderState, { kind: "attention" }>["reason"]): SafeText {
  switch (reason) {
    case "auth":
      return ui({ en: "check the key (/keys)", es: "revisa la clave (/claves)" });
    case "balance":
      return ui({ en: "no balance left", es: "sin saldo" });
    case "verification":
      return ui({ en: "verify your account", es: "verifica tu cuenta" });
    case "paid-only":
      return ui({ en: "paid only now", es: "ahora solo de pago" });
    default:
      return unreachable(reason);
  }
}

export function failureText(kind: FailureKind | "cooldown" | "no_key"): SafeText {
  switch (kind) {
    case "rate_limited":
      return ui({ en: "limit, 429", es: "límite, 429" });
    case "auth":
      return ui({ en: "key rejected", es: "clave rechazada" });
    case "not_found":
      return ui({ en: "model not found", es: "modelo no encontrado" });
    case "bad_request":
      return ui({ en: "request rejected", es: "petición rechazada" });
    case "upstream":
      return ui({ en: "provider error", es: "error del proveedor" });
    case "network":
      return ui({ en: "network error", es: "error de red" });
    case "timeout":
      return ui({ en: "no answer in time", es: "sin respuesta a tiempo" });
    case "empty":
      return ui({ en: "empty answer", es: "respuesta vacía" });
    case "cooldown":
      return ui({ en: "paused", es: "en pausa" });
    case "no_key":
      return ui({ en: "no key", es: "sin clave" });
    default:
      return unreachable(kind);
  }
}

/** The catalog name when it is short (Groq), else the provider id (kilo for "Kilo AI Gateway"). */
export function shortName(usage: Pick<ProviderUsage, "name" | "provider">, max: number): SafeText {
  return usage.name.length <= max ? label(usage.name, max) : label(usage.provider, max);
}

/** Tokens today: a number only when answers reported it; `≥N (k sin dato)` when some did not; `?` when none did. */
export function tokensText(today: ProviderUsage["today"]): SafeText {
  if (today.tokens === undefined) return today.tokensUnknown > 0 || today.ok > 0 ? unknownMark() : ui({ en: "—", es: "—" });
  const own = joinSafe([compact(today.tokens), ui({ en: "*", es: "*" })]);
  if (today.tokensUnknown === 0) return own;
  return uiFormat({ en: "≥{n} ({k} answers without data)", es: "≥{n} ({k} respuestas sin dato)" }, { n: own, k: count(today.tokensUnknown) });
}

/* ───────────────────────── Prose inside choice boxes ───────────────────────── */

/** The inside width of a box drawn at the view width (drawBox: two borders and two spaces). */
export function boxInner(ctx: Pick<ViewContext, "width">): number {
  return Math.max(1, Math.floor(ctx.width) - 4);
}

/**
 * Our own prose for a box body, wrapped at word breaks. drawBox wraps losslessly by cell, which a
 * command or a diff needs (§7.4) but which splits words in a sentence; never use this on them.
 */
export function prose(text: SafeText, ctx: Pick<ViewContext, "width">): SafeText[] {
  return wrapText(text, boxInner(ctx));
}

/** An option label of our own prose, pre-broken at words for the `› 1. ` hanging indent. */
export function proseLabel(text: SafeText, ctx: Pick<ViewContext, "width">): SafeText {
  return joinSafe(wrapText(text, Math.max(1, boxInner(ctx) - 5)), ui({ en: "\n", es: "\n" }));
}
