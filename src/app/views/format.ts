import type { ModelFacts } from "../../agent/service/status.js";
import { withoutFreeSuffix } from "../../agent/service/model-search.js";
import type { Localized, Provider, Quota } from "../../catalog/schema.js";
import type { FailureKind } from "../../gateway/retry.js";
import type { AnswerOrigin } from "../../agent/types.js";
import { formatModelPrice } from "../../agent/orchestrator/pricing.js";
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

/**
 * Card text from the shared builders (service/cards.ts, copy.ts) that is not a static literal at the call
 * site: an option label, a body line, a title. Some are filled (a provider, a count), so it goes through
 * safeLabel like any other text, never through ui(); one line, no length limit.
 */
export function cardText(text: Localized): SafeText {
  return safeLabel(tr(text), Number.POSITIVE_INFINITY);
}

const KNOWN_SHORT_MODELS: Readonly<Record<string, string>> = {
  "claude-opus-4-6": "Opus 4.6",
  "claude-sonnet-4-6": "Sonnet 4.6",
  "claude-haiku-4-5": "Haiku 4.5",
  "gpt-5.2": "GPT-5.2",
  "gpt-5-mini": "GPT-5 Mini",
  "o4-mini": "o4-mini",
  "o3": "o3",
  "gemini-4-neon": "Gemini 4 Neon",
  "gemini-4-argon": "Gemini 4 Argon",
  "gemini-4-carbon": "Gemini 4 Carbon",
  "gemini-4-hydrogen": "Gemini 4 Hydrogen",
  "gemini-3.8-flash": "Gemini 3.8 Flash",
  "gemini-3.6-flash": "Gemini 3.6 Flash",
  "gemini-3.5-flash-lite": "Gemini 3.5 Lite",
  "gemini-3.1-flash-lite": "Gemini 3.1 Lite",
  "gemma-4-31b-it": "Gemma 4 31B",
  "gemma-4-26b-a4b-it": "Gemma 4 26B",
  "kimi-k3.1-pro": "Kimi K3.1 Pro",
  "glm-5.3-flash": "GLM 5.3 Flash",
  "glm-4.7-flash": "GLM 4.7 Flash",
  "nemotron-3-ultra-550b-a55b": "Nemotron 3 Ultra",
  "gpt-oss-120b": "GPT-OSS 120B",
  "gpt-oss-20b": "GPT-OSS 20B",
  "qwen3.8-27b": "Qwen 3.8 27B",
  "deepseek-chat": "DeepSeek V3",
  "deepseek-reasoner": "DeepSeek R1",
  "grok-4.7": "Grok 4.7",
  "grok-4": "Grok 4",
  "grok-3-mini": "Grok 3 Mini",
  "devstral-medium-latest": "Devstral Medium",
  "mistral-large-latest": "Mistral Large",
  "codestral-latest": "Codestral",
  "north-mini-code-1.0": "North Mini Code",
  "kilo-auto/free": "Kilo Auto",
  "ernie-5.5-flash-preview": "Ernie 5.5 Flash",
  "flint-v1.1": "Flint v1.1",
};

/** Turns a raw provider/org/model:free slug into a crisp human name (e.g. "Haiku 4.5", "Nemotron 3 Ultra"). */
export function shortModelText(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith("freevibe/")) return trimmed;
  const noFree = trimmed.replace(/:free$/i, "");
  const parts = noFree.split("/");
  const last = (parts[parts.length - 1] ?? noFree).replace(/[-_](?:\d{4}|\d{6}|\d{8})$/u, "");
  const twoPart = parts.slice(-2).join("/");
  if (KNOWN_SHORT_MODELS[noFree]) return KNOWN_SHORT_MODELS[noFree];
  if (KNOWN_SHORT_MODELS[twoPart]) return KNOWN_SHORT_MODELS[twoPart];
  if (KNOWN_SHORT_MODELS[last]) return KNOWN_SHORT_MODELS[last];

  // Live marketplace ids (OpenRouter): DeepSeek V3.1, Qwen3 Coder Plus, Kimi K2, GLM 4.7...
  const tidy = (text: string): string => text
    .replace(/\b(\d+(?:\.\d+)?)([bmk])\b/giu, (_all, n: string, u: string) => `${n}${u.toUpperCase()}`)
    .replace(/\bm(\d+)\b/giu, (_all, n: string) => `M${n}`)
    .replace(/\boss\b/giu, "OSS")
    .replace(/\bgpt\b/giu, "GPT")
    .replace(/(^|[\s-])([a-z])/gu, (_all, sep: string, ch: string) => `${sep}${ch.toUpperCase()}`)
    .replace(/-/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  const family = (prefix: string, rest: string): string => tidy(`${prefix} ${rest}`);
  const titled = last
    .replace(/[-_.]+/gu, " ")
    .replace(/\b(gpt|glm|qwen|kimi|glm)\b/giu, (m) => m.toUpperCase())
    .replace(/\b(\d+(?:\.\d+)?[a-z]?)\b/giu, (m) => m)
    .replace(/\s+/gu, " ")
    .trim();
  if (/^deepseek-chat/i.test(last)) return family("DeepSeek", last.replace(/^deepseek-chat-?/i, "").replace(/^v/i, "V") || "V3");
  if (/^deepseek-r1/i.test(last)) return family("DeepSeek R1", last.replace(/^deepseek-r1-?/i, ""));
  if (/^deepseek/i.test(last)) return family("DeepSeek", last.replace(/^deepseek-?/i, ""));
  if (/qwen/i.test(last)) return family("Qwen", last.replace(/^qwen-?/i, ""));
  if (/^kimi/i.test(last)) return family("Kimi", last.replace(/^kimi-?/i, "").replace(/^k/i, "K"));
  if (/^glm/i.test(last)) return family("GLM", last.replace(/^glm-?/i, ""));
  if (/minimax/i.test(last)) return family("MiniMax", last.replace(/^minimax-?/i, ""));
  if (/^claude/i.test(last)) return titleCase(firstWords(last.replace(/^claude-?/i, "")));
  if (/^gemini/i.test(last)) return family("Gemini", last.replace(/^gemini-?/i, ""));
  if (/^gpt/i.test(last)) return last.toUpperCase().startsWith("GPT") ? last : family("GPT", last.replace(/^gpt-?/i, ""));
  if (/^grok/i.test(last)) return family("Grok", last.replace(/^grok-?/i, ""));
  return titled === titled.toLowerCase() ? titleCase(titled) : titled || last;}

function firstWords(text: string): string {
  const pieces = text.split(/[-_]/u).filter(Boolean);
  return pieces.length > 2 ? pieces.slice(-2).join(" ") : pieces.join(" ");
}

function titleCase(text: string): string {
  return text.replace(/\b\w/gu, (c) => c.toUpperCase()).replace(/(\d)-(\d)/gu, "$1.$2");
}

/** Crisp model badge, optionally with provider tag (`Nemotron 3 Ultra`). */
export function shortModel(raw: string, max = 28): SafeText {
  return safeLabel(shortModelText(raw), max);
}

/** Moved to the shared service layer (status.ts); re-exported so the views keep importing it from here. */
export type { ModelFacts } from "../../agent/service/status.js";

/** Alias routes pick the model themselves, so the requested name is not the model that answered. */
export function isAliasModel(model: string): boolean {
  const id = model.toLowerCase();
  return id.startsWith("freevibe/") || id === "kilo-auto/free" || id.endsWith("/kilo-auto/free") || id === "openrouter/free" || id === "openrouter/auto" || id === "free" || id === "auto";
}

/** The name a person sees: the API's display name (no `Org: ` prefix) when known, else a tidy id. */
export function modelName(raw: string, facts?: Pick<ModelFacts, "name">, max = 32): SafeText {
  // "Org: " and a trailing "(free)" are noise next to the price badge.
  const name = withoutFreeSuffix(facts?.name?.replace(/^[^:]{1,40}:\s+/u, "") ?? "").trim();
  return name ? safeLabel(name, max) : shortModel(raw, max);
}

/** Price tone (spec palette): free success, output ≤ $2.5 plain, ≤ $16 warning, above danger. */
export function priceBadge(facts: Pick<ModelFacts, "isFree" | "inputPer1M" | "outputPer1M" | "priceGuessed">, theme: Theme): SafeText {
  const lang = tr({ en: "en", es: "es" }) === "en" ? "en" : "es";
  const free = facts.isFree || (facts.inputPer1M <= 0 && facts.outputPer1M <= 0);
  const text = safeLabel(`${facts.priceGuessed && !free ? "~" : ""}${formatModelPrice(facts, lang)}`, 24);
  if (free) return theme.style.success(text);
  if (facts.outputPer1M <= 2.5) return theme.style.text(text);
  if (facts.outputPer1M <= 16) return theme.style.warning(text);
  return theme.style.danger(text);
}

/** `$0.27/$1.1/1M`, or just `gratis`: a free model has no per-million rate to show. */
export function pricePerMillion(facts: Pick<ModelFacts, "isFree" | "inputPer1M" | "outputPer1M">): SafeText {
  const lang = tr({ en: "en", es: "es" }) === "en" ? "en" : "es";
  const free = facts.isFree || (facts.inputPer1M <= 0 && facts.outputPer1M <= 0);
  return safeLabel(free ? formatModelPrice(facts, lang) : `${formatModelPrice(facts, lang)}/1M`, 24);
}

/** `Nemotron 3 Ultra gratis`: the name, then the price badge when the price is known. */
export function modelBadge(raw: string, facts: ModelFacts | undefined, theme: Theme, max = 32): SafeText {
  const name = modelName(raw, facts, max);
  return facts ? joinSafe([name, SPACE(), priceBadge(facts, theme)]) : name;
}

/** Shortens `/Users/name/foo` or `/home/name/foo` to `~/foo` for clean display. */
export function shortFolder(folder: string, max: number = MAX_PATH): SafeText {
  const shortened = folder.replace(/^\/(?:Users|home)\/[^/]+(?=\/|$)/u, "~");
  return safeLabel(shortened, max);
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

/** "hace 55 min" / "hace 3 h" (en: "55 min ago"): minutes under an hour, then rounded hours. */
export function ago(ms: number): SafeText {
  const minutes = Math.max(0, Math.round(ms / MINUTE_MS));
  return minutes < 60
    ? uiFormat({ en: "{n} min ago", es: "hace {n} min" }, { n: count(minutes) })
    : uiFormat({ en: "{n} h ago", es: "hace {n} h" }, { n: count(Math.round(minutes / 60)) });
}

/** "820 B", "4,1 kB", "1,2 MB" (SI units, one decimal from 1 kB). */
export function byteSize(value: number): SafeText {
  const safe = Math.max(0, Math.round(value));
  if (safe < 1_000) return uiFormat({ en: "{n} B", es: "{n} B" }, { n: count(safe) });
  if (safe < 1_000_000) return uiFormat({ en: "{n} kB", es: "{n} kB" }, { n: safeNumber(safe / 1_000, { minimumFractionDigits: 1, maximumFractionDigits: 1 }) });
  return uiFormat({ en: "{n} MB", es: "{n} MB" }, { n: safeNumber(safe / 1_000_000, { minimumFractionDigits: 1, maximumFractionDigits: 1 }) });
}

/**
 * `provider › served model`. Rule 8: the served model is shown; when it is unknown the requested
 * model is shown with a dim "(pedido)", so an alias never reads as the model that answered.
 */
export function originLabel(origin: AnswerOrigin, theme: Theme): SafeText {
  const provider = label(origin.provider);
  const arrow = theme.glyph.prompt;
  if (origin.served !== undefined) return joinSafe([provider, SPACE(), arrow, SPACE(), label(origin.served, MAX_MODEL)]);
  return joinSafe([provider, SPACE(), arrow, SPACE(), label(origin.model, MAX_MODEL), SPACE(), theme.style.textMuted(ui({ en: "(requested)", es: "(pedido)" }))]);
}

/** The privacy badge (§7.9 table). `long` is the answer tag's wording (§7.2). */
export function privacyBadge(privacy: PrivacyClass, theme: Theme, long = false): SafeText {
  switch (privacy) {
    case "yes":
      return theme.style.warning(long ? ui({ en: "! may train on your data", es: "! puede entrenar con tus datos" }) : ui({ en: "! may train", es: "! puede entrenar" }));
    case "unknown":
      return theme.style.warning(ui({ en: "privacy unconfirmed", es: "privacidad sin confirmar" }));
    case "opt-out":
      return theme.style.warning(ui({ en: "trains unless you opt out", es: "entrena salvo que lo desactives" }));
    case "no":
      return theme.style.success(ui({ en: "doesn't train (per its policy)", es: "no entrena (según su política)" }));
    case "local":
      return theme.style.success(ui({ en: "local", es: "local" }));
    case "leaves-machine":
      return theme.style.warning(ui({ en: "Ollama Cloud: leaves your computer", es: "Ollama Cloud: sale de tu ordenador" }));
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
    // Plain words (Task 9): /uso and the quota card are on the screens a new user meets.
    case "requests":
      return ui({ en: "requests", es: "peticiones" });
    case "tokens":
      return ui({ en: "of text", es: "de texto" });
    case "input-tokens":
      return ui({ en: "of text sent", es: "de texto enviado" });
    case "output-tokens":
      return ui({ en: "of text received", es: "de texto recibido" });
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
      return theme.style.success(ui({ en: "ready", es: "listo" }));
    case "no-key":
      return theme.style.textMuted(ui({ en: "no key", es: "sin clave" }));
    case "not-running":
      return theme.style.warning(ui({ en: "not running", es: "no está abierto" }));
    case "disabled":
      return theme.style.textMuted(ui({ en: "disabled", es: "desactivado" }));
    case "no-local-model":
      return theme.style.warning(ui({ en: "no local model", es: "sin modelo local" }));
    case "attention":
      return theme.style.warning(attentionText(state.reason));
    case "resting":
      return theme.style.warning(uiFormat({ en: "paused until {t} ({r})", es: "en pausa hasta {t} ({r})" }, { t: clock(state.until, ctx.timeZone), r: failureText(state.reason) }));
    case "exhausted":
      return theme.style.danger(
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
