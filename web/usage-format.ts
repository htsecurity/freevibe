/**
 * Uso y cuotas text, pure so it is tested in both languages (S8-R2-01, P76). It follows the TUI's `/uso`
 * (src/app/views/usage-panel.ts and format.ts) rule by rule: X/Y only with a limit, `*` on freevibe's own
 * counts, `~` on estimates, `?` when unknown, every reset with its source, our pause and the provider's
 * reset as separate states, the shared scope named, and idle providers listed with a dash.
 */
import type { UsageMeterWire, UsageModelWire, UsageRowWire } from "../src/web/protocol-admin.js";
import type { StatusMeterWire } from "../src/web/protocol.js";
import type { Translate } from "./admin-format.js";
import type { MessageKey } from "./i18n-strings.js";

export interface UsageContext {
  readonly t: Translate;
  /** "es-ES" or "en-GB": number grouping and the date in the header. */
  readonly locale: string;
  /** Tests pin it; the page uses the browser's (the same computer as the daemon). */
  readonly timeZone?: string;
}

export type UsageTone = "success" | "muted" | "warning" | "danger";

const UNIT_KEYS: Readonly<Record<string, MessageKey>> = {
  requests: "unitRequests", tokens: "unitTokens", "input-tokens": "unitInputTokens", "output-tokens": "unitOutputTokens", neurons: "unitNeurons", calls: "unitCalls",
};
const WINDOW_KEYS: Readonly<Record<string, MessageKey>> = { minute: "windowMinute", hour: "windowHour", day: "windowDay", month: "windowMonth" };
const STATE_KEYS: Readonly<Record<string, MessageKey>> = {
  ready: "usageStateReady", "no-key": "usageStateNoKey", "not-running": "usageStateNotRunning", disabled: "usageStateDisabled", "no-local-model": "usageStateNoLocalModel",
};
const ATTENTION_KEYS: Readonly<Record<string, MessageKey>> = {
  auth: "usageAttentionAuth", balance: "usageAttentionBalance", verification: "usageAttentionVerification", "paid-only": "usageAttentionPaidOnly",
};
const FAILURE_KEYS: Readonly<Record<string, MessageKey>> = {
  rate_limited: "usageFailRateLimited", auth: "usageFailAuth", not_found: "usageFailNotFound", bad_request: "usageFailBadRequest", upstream: "usageFailUpstream",
  network: "usageFailNetwork", timeout: "usageFailTimeout", empty: "usageFailEmpty", cooldown: "usageFailCooldown", no_key: "usageStateNoKey",
};
const SHARED_KEYS: Readonly<Record<string, MessageKey>> = {
  ip: "usageSharedIp", account: "usageSharedAccount", organization: "usageSharedOrganization", project: "usageSharedProject",
};
const RESET_KEYS: Readonly<Record<string, MessageKey>> = { header: "usageResetHeader", body: "usageResetBody" };
const TONES: Readonly<Record<string, UsageTone>> = {
  ready: "success", "no-key": "muted", disabled: "muted", "not-running": "warning", "no-local-model": "warning", attention: "warning", resting: "warning", exhausted: "danger",
};
const MAX_EXTRA_METERS = 3;
/** The TUI footer's rule (src/app/views/footer.ts): a meter earns a place at 70 % of its limit, two at most. */
const STATUS_METER_SHOWN_AT = 0.7;
const MAX_STATUS_METERS = 2;

/** An integer, always grouped (1.353 in es, 1,353 in en). */
export function count(value: number, ctx: UsageContext): string {
  return new Intl.NumberFormat(ctx.locale, { useGrouping: "always", maximumFractionDigits: 0 }).format(Math.round(value));
}

/** 3,1k / 41k / 1,2M for token counts. */
export function compact(value: number, ctx: UsageContext): string {
  const format = (amount: number, digits: number): string => new Intl.NumberFormat(ctx.locale, { maximumFractionDigits: digits }).format(amount);
  if (value < 1_000) return count(value, ctx);
  if (value < 1_000_000) return `${format(value / 1_000, value < 10_000 ? 1 : 0)}k`;
  return `${format(value / 1_000_000, 1)}M`;
}

/** "HH:MM" on this computer's clock. */
export function clockText(ms: number, ctx: UsageContext): string {
  return new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false, ...(ctx.timeZone !== undefined ? { timeZone: ctx.timeZone } : {}) }).format(ms);
}

const dotted = (parts: readonly (string | undefined)[]): string => parts.filter((part): part is string => part !== undefined && part.length > 0).join(" · ");
const unitText = (unit: string, ctx: UsageContext): string => (UNIT_KEYS[unit] !== undefined ? ctx.t(UNIT_KEYS[unit]) : unit);
const windowText = (window: string, ctx: UsageContext): string => (WINDOW_KEYS[window] !== undefined ? ctx.t(WINDOW_KEYS[window]) : `/${window}`);

export function stateTone(state: string): UsageTone {
  return TONES[state] ?? "warning";
}

/** Rule 6: our own pause ("en pausa hasta") and the provider's reset ("agotado, vuelve") never mix. */
export function stateText(state: Pick<UsageModelWire, "state" | "until" | "reason">, ctx: UsageContext): string {
  const plain = STATE_KEYS[state.state];
  if (plain !== undefined) return ctx.t(plain);
  if (state.state === "attention") return ctx.t(ATTENTION_KEYS[state.reason ?? ""] ?? "usageAttentionAuth");
  if (state.state === "resting" && state.until !== undefined) {
    return ctx.t("usageResting", { t: clockText(state.until, ctx), r: ctx.t(FAILURE_KEYS[state.reason ?? ""] ?? "usageFailCooldown") });
  }
  if (state.state === "exhausted") return state.until !== undefined ? ctx.t("usageExhaustedAt", { t: clockText(state.until, ctx) }) : ctx.t("usageExhausted");
  return state.state;
}

/** X: a live value as the provider sent it, else our own count with `*` (and `~` when estimated). */
function usedText(meter: Pick<UsageMeterWire, "used" | "basis">, ctx: UsageContext): string {
  if (meter.basis === "live") return count(meter.used, ctx);
  if (meter.basis === "estimate") return `~${compact(meter.used, ctx)}*`;
  return `${count(meter.used, ctx)}*`;
}

export function sharedText(meter: Pick<UsageMeterWire, "shared" | "scope">, ctx: UsageContext): string | undefined {
  if (!meter.shared) return undefined;
  return ctx.t(SHARED_KEYS[meter.scope ?? ""] ?? "usageSharedOther");
}

/** "41* de 200" written as the TUI does (en vivo, quedan): a fraction only with a limit, "quedan" only from a live reading. */
export function meterText(meter: UsageMeterWire, ctx: UsageContext, withShared = true): string {
  const amount = meter.limit !== undefined ? `${usedText(meter, ctx)}/${count(meter.limit, ctx)}` : usedText(meter, ctx);
  const main = `${amount} ${unitText(meter.unit, ctx)}${windowText(meter.window, ctx)}`;
  const isLive = meter.observedAt !== undefined && (meter.basis === "live" || meter.limitBasis === "live");
  const head = isLive && meter.observedAt !== undefined ? `${main} ${ctx.t("usageLiveAt", { t: clockText(meter.observedAt, ctx) })}` : main;
  const left = meter.remaining !== undefined ? ctx.t("usageLeft", { n: count(meter.remaining, ctx) }) : undefined;
  return dotted([head, left, withShared ? sharedText(meter, ctx) : undefined]);
}

/** The status line's meters (P76): "groq 412/1.000 pet./día" for the first two near their limit; the rest live in Uso. */
export function statusMeterTexts(meters: readonly StatusMeterWire[] | undefined, ctx: UsageContext): string[] {
  return (meters ?? [])
    .filter(({ meter }) => meter.limit !== undefined && meter.limit > 0 && meter.used / meter.limit >= STATUS_METER_SHOWN_AT)
    .slice(0, MAX_STATUS_METERS)
    .map(({ provider, meter }) => `${provider} ${meterText(meter, ctx, false)}`);
}

/** Rule 5: every reset names its source, in local time with the provider's rule alongside. */
export function resetText(meter: Pick<UsageMeterWire, "resetsAt" | "resetBasis" | "resetRule">, ctx: UsageContext): string {
  if (meter.resetsAt === undefined) return ctx.t(meter.resetRule === "rolling" ? "usageRolling" : "usageNotPublished");
  const time = clockText(meter.resetsAt, ctx);
  if (meter.resetBasis === "catalog-calendar") {
    const key: MessageKey = meter.resetRule === "calendar-utc" ? "usageResetUtc" : meter.resetRule === "calendar-pacific" ? "usageResetPacific" : "usageResetDocs";
    return ctx.t(key, { t: time });
  }
  return ctx.t(RESET_KEYS[meter.resetBasis ?? ""] ?? "usageResetUnknown", { t: time });
}

const idle = (row: Pick<UsageRowWire, "state">): boolean => row.state === "no-key" || row.state === "disabled";

/** The meter shown in the row: a live one first, then the one closest to its limit, then the busiest. */
export function headline(meters: readonly UsageMeterWire[]): UsageMeterWire | undefined {
  const score = (meter: UsageMeterWire): number => (meter.basis === "live" || meter.limitBasis === "live" ? 2 : 0) + (meter.limit !== undefined ? meter.used / meter.limit : 0) + (meter.used > 0 ? 1 : 0);
  return meters.reduce<UsageMeterWire | undefined>((best, meter) => (best === undefined || score(meter) > score(best) ? meter : best), undefined);
}

/** Tokens today: a number only when answers reported it; `≥N (k sin dato)` when some did not; `?` when none did. */
export function tokensText(today: UsageRowWire["today"], ctx: UsageContext): string {
  const unknown = today.tokensUnknown ?? 0;
  if (today.tokens === undefined) return unknown > 0 || today.ok > 0 ? "?" : ctx.t("usageNoUse");
  const own = `${compact(today.tokens, ctx)}*`;
  return unknown === 0 ? own : ctx.t("usageTokensPartial", { n: own, k: count(unknown, ctx) });
}

/** "1 petición hoy*", or a dash for a provider with no key and no use (the TUI's Hoy* column). */
export function todayText(row: Pick<UsageRowWire, "state" | "today">, ctx: UsageContext): string {
  if (row.today.requests === 0 && idle(row)) return ctx.t("usageNoUse");
  return row.today.requests === 1 ? ctx.t("usageTodayOne") : ctx.t("usageToday", { n: count(row.today.requests, ctx) });
}

/** The usage column: the headline meter, a published limit for an idle provider, local tokens, or what is unknown. */
export function usageCellText(row: UsageRowWire, ctx: UsageContext): string {
  const meter = headline(row.meters);
  if (meter === undefined) {
    if (row.local !== undefined) return ctx.t("usageLocalTokens", { n: tokensText(row.today, ctx) });
    if (idle(row)) return ctx.t("usageNoUse");
    return ctx.t(row.published === true ? "usageNoNumber" : "usageNoPublished");
  }
  if (idle(row)) return meter.limit !== undefined ? `${count(meter.limit, ctx)} ${unitText(meter.unit, ctx)}${windowText(meter.window, ctx)}` : ctx.t("usageNoUse");
  const text = meterText(meter, ctx, false);
  return meter.model !== undefined ? `${text} (${meter.model})` : text;
}

/** The reset column: where the local model runs, where to connect, or the headline meter's reset and scope. */
export function resetColumnText(row: UsageRowWire, ctx: UsageContext): string {
  if (row.local !== undefined) return ctx.t(row.local.staysLocal ? "usageLocalStays" : "usageLocalCloud");
  if (row.state === "no-key") return ctx.t("usageConnectHint");
  const meter = headline(row.meters);
  if (meter === undefined) return ctx.t("usageNotPublished");
  return dotted([resetText(meter, ctx), sharedText(meter, ctx)]);
}

/** The row's usage and reset columns as one line; an idle provider with nothing to show reads only where to connect it. */
export function usageLineText(row: UsageRowWire, ctx: UsageContext): string {
  const usage = usageCellText(row, ctx);
  return dotted([usage === ctx.t("usageNoUse") ? undefined : usage, resetColumnText(row, ctx)]);
}

/** Lines under a provider: the served model, the live note, other meters in use, and how many more the detail holds. */
export function extraLines(row: UsageRowWire, ctx: UsageContext): readonly string[] {
  const shown = headline(row.meters);
  const others = idle(row) ? [] : row.meters.filter((meter) => meter !== shown && (meter.used > 0 || meter.basis === "live"));
  const meters = others.slice(0, MAX_EXTRA_METERS).map((meter) => `${meter.model !== undefined ? `${meter.model}: ` : ""}${dotted([meterText(meter, ctx, false), resetText(meter, ctx)])}`);
  const hidden = idle(row) ? 0 : row.meters.length - (shown !== undefined ? 1 : 0) - meters.length;
  const more = hidden === 1 ? [ctx.t("usageMoreOne")] : hidden > 1 ? [ctx.t("usageMore", { n: count(hidden, ctx) })] : [];
  const served = row.servedModel !== undefined ? [ctx.t("usageAnswered", { m: row.servedModel })] : [];
  const live = row.meters.some((meter) => meter.basis === "live") ? [ctx.t("usageLiveNote")] : [];
  return [...served, ...live, ...meters, ...more];
}

export interface UsageDetail {
  readonly lines: readonly string[];
  readonly sources: readonly { readonly label: string; readonly url: string }[];
}

/** The TUI's Enter on a row: today's outcomes, each model's state and meters, every meter, the last live reading, the sources. */
export function detailOf(row: UsageRowWire, ctx: UsageContext): UsageDetail {
  const { today } = row;
  const outcomes = ctx.t("usageOutcomes", { ok: `${count(today.ok, ctx)}*`, rl: `${count(today.rateLimited, ctx)}*`, f: `${count(today.failed, ctx)}*`, t: tokensText(today, ctx) });
  const models = (row.models ?? []).map((item) => dotted([item.model, stateText(item, ctx), ...row.meters.filter((meter) => meter.model === item.model).map((meter) => meterText(meter, ctx, false))]));
  const meters = row.meters.filter((meter) => meter.model === undefined).map((meter) => dotted([meterText(meter, ctx, false), resetText(meter, ctx), sharedText(meter, ctx)]));
  const observed = row.meters.map((meter) => meter.observedAt).filter((at): at is number => at !== undefined);
  const live = ctx.t("usageLastLive", { t: observed.length > 0 ? clockText(Math.max(...observed), ctx) : "?" });
  return { lines: [outcomes, ...models, ...meters, live], sources: (row.sources ?? []).map((source) => ({ label: source.quota, url: source.url })) };
}

/** "Uso · lunes, 8 dic · 14:30 (hora de tu ordenador)". */
export function headerText(now: number, ctx: UsageContext): string {
  const date = new Intl.DateTimeFormat(ctx.locale, { weekday: "long", day: "numeric", month: "short", ...(ctx.timeZone !== undefined ? { timeZone: ctx.timeZone } : {}) }).format(now);
  return ctx.t("usageHeader", { d: date, t: clockText(now, ctx) });
}

/** Who may train on what is sent, per the catalog (the TUI's last panel line); undefined when none. */
export function trainersText(rows: readonly UsageRowWire[], ctx: UsageContext): string | undefined {
  const names = rows.filter((row) => row.privacy === "yes").map((row) => row.name);
  return names.length > 0 ? ctx.t("usageTrainers", { p: names.join(", ") }) : undefined;
}
