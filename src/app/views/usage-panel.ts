import { isLocalOllamaModel } from "../../agent/gateway/agent-routes.js";
import type { Provider } from "../../catalog/schema.js";
import { getLang } from "../../lib/lang.js";
import { joinSafe, ui, uiFormat, type SafeText } from "../../lib/safe-text.js";
import type { ChoicePrompt } from "../../tui/screen.js";
import { spaces } from "../../tui/theme.js";
import { textWidth } from "../../tui/width.js";
import { wrapText } from "../../tui/wrap.js";
import type { Meter, ProviderState, ProviderUsage } from "../../usage/types.js";
import type { SeenLimit } from "../../usage/view.js";
import {
  clock, count, dotted, heading, indented, label, limitOnlyText, MAX_MODEL, meterText, ownCount, quotaOf, resetText, sharedText, stateText, tokensText, unitLabel, unknownMark, unreachable, windowLabel, type ViewContext,
} from "./format.js";

/**
 * The `/uso` panel (spec §7.7, §8.3, §8.4). Every number comes from S6's ProviderUsage: X/Y only
 * when the meter has a limit, `*` on own counts, `~` on estimates, `?` when unknown, every reset
 * with its source, our pause and the provider's own reset as separate states, the served model
 * (never the alias), and limits seen in error bodies as «límite visto», never as Y. At 100 columns
 * and over each provider takes one row; under 100, two.
 */

export interface UsageRow {
  readonly usage: ProviderUsage;
  /** The catalog entry: quota scopes, reset zones, sources, published text limits. */
  readonly provider?: Provider;
  /** S6 `seenLimits()`: limits stated in error bodies (rule 9). */
  readonly seen?: readonly SeenLimit[];
}

export type UsageChoice = { readonly kind: "detail"; readonly provider: string } | { readonly kind: "refresh" } | { readonly kind: "close" };

export const WIDE_PANEL = 100;
/** Rows of the menu under the panel: short, so the table printed above it stays in view. */
export const DETAIL_MENU_ROWS = 10;
const COLUMNS = { name: 13, state: 27, today: 7, usage: 26 } as const;

function headerLines(ctx: ViewContext): SafeText[] {
  const date = new Intl.DateTimeFormat(getLang() === "es" ? "es-ES" : "en-GB", { weekday: "long", day: "numeric", month: "short", timeZone: ctx.timeZone }).format(new Date(ctx.now));
  return heading(uiFormat({ en: "Usage · {d} · {t} (your computer's time)", es: "Uso · {d} · {t} (hora de tu ordenador)" }, { d: label(date, 40), t: clock(ctx.now, ctx.timeZone) }), ctx);
}

function cell(text: SafeText, width: number): SafeText {
  return joinSafe([text, spaces(Math.max(1, width - textWidth(text)))]);
}

function todayText(usage: ProviderUsage): SafeText {
  if (usage.today.requests === 0 && (usage.state.kind === "no-key" || usage.state.kind === "disabled")) return ui({ en: "—", es: "—" });
  return ownCount(usage.today.requests);
}

/** The usage column when no meter exists: local tokens, a published text-only limit, or nothing known. */
function noMeterText(row: UsageRow, ctx: ViewContext): SafeText {
  const { usage, provider } = row;
  if (provider?.kind === "local") return joinSafe([tokensText(usage.today), ui({ en: " of text", es: " de texto" })]);
  if (usage.state.kind === "no-key" || usage.state.kind === "disabled") return ui({ en: "—", es: "—" });
  if (provider && provider.quotas.length > 0) return ctx.theme.style.textMuted(ui({ en: "no number we can show", es: "sin cifra que podamos mostrar" }));
  return ctx.theme.style.textMuted(ui({ en: "no published number", es: "sin cifra publicada" }));
}

/** The local row's model is really local: the configured one and the last one that answered (no `:cloud`). */
function staysLocal(usage: ProviderUsage): boolean {
  const served = usage.lastAnswer?.servedModel;
  return usage.privacy === "local" && (served === undefined || isLocalOllamaModel(served));
}

function resetColumn(row: UsageRow, meter: Meter | undefined, ctx: ViewContext): SafeText {
  const { usage, provider } = row;
  if (provider?.kind === "local") return staysLocal(usage)
    ? ui({ en: "no limit · doesn't leave your computer", es: "sin límite · no sale de tu ordenador" })
    : ui({ en: "Ollama Cloud: leaves your computer", es: "Ollama Cloud: sale de tu ordenador" });
  if (usage.state.kind === "no-key") return uiFormat({ en: "/keys {p}", es: "/claves {p}" }, { p: label(usage.provider) });
  if (!meter) return ui({ en: "not published", es: "no publicado" });
  const quota = quotaOf(provider, meter);
  return dotted([resetText(meter, ctx, quota), sharedText(meter, quota)]);
}

/** The meter shown in the row: a live one first, then the one closest to its limit, then the busiest. */
function headline(meters: readonly Meter[]): Meter | undefined {
  const score = (meter: Meter): number => (meter.usedBasis === "live" || meter.limitBasis === "live" ? 2 : 0) + (meter.limit !== undefined ? meter.used / meter.limit : 0) + (meter.used > 0 ? 1 : 0);
  return meters.reduce<Meter | undefined>((best, meter) => (!best || score(meter) > score(best) ? meter : best), undefined);
}

const MAX_EXTRA_METERS = 3;

/** Extra lines under a provider: the served model, other meters in use, limits seen in errors. */
function extraLines(row: UsageRow, shown: Meter | undefined, ctx: ViewContext): SafeText[] {
  const { usage, provider } = row;
  const others = idle(usage) ? [] : usage.meters.filter((meter) => meter !== shown && (meter.used > 0 || meter.usedBasis === "live"));
  const meters = others.slice(0, MAX_EXTRA_METERS).map((meter) => {
    const quota = quotaOf(provider, meter);
    const name = meter.model !== undefined ? joinSafe([label(meter.model, MAX_MODEL), ui({ en: ": ", es: ": " })]) : ui({ en: "", es: "" });
    return joinSafe([name, dotted([meterText(meter, ctx, quota, false), resetText(meter, ctx, quota)])]);
  });
  const hidden = idle(usage) ? 0 : usage.meters.length - (shown ? 1 : 0) - meters.length;
  const more = hidden === 1
    ? [ctx.theme.style.textMuted(ui({ en: "1 more limit: Enter", es: "1 límite más: Enter" }))]
    : hidden > 1 ? [ctx.theme.style.textMuted(uiFormat({ en: "{n} more limits: Enter", es: "{n} límites más: Enter" }, { n: count(hidden) }))] : [];
  const seen = (row.seen ?? []).map((item) =>
    uiFormat({ en: "limit seen: {n} {u}{w} ({t})", es: "límite visto: {n} {u}{w} ({t})" }, { n: count(item.limit), u: unitLabel(item.unit), w: windowLabel(item.window), t: clock(item.observedAt, ctx.timeZone) }),
  );
  const served = usage.lastAnswer?.servedModel !== undefined ? [ctx.theme.style.textMuted(uiFormat({ en: "answered: {m}", es: "respondió: {m}" }, { m: label(usage.lastAnswer.servedModel, MAX_MODEL) }))] : [];
  const live = usage.meters.some((meter) => meter.usedBasis === "live") ? [ctx.theme.style.textMuted(ui({ en: "(live: includes other apps)", es: "(en vivo: incluye otras apps)" }))] : [];
  return [...served, ...live, ...meters, ...more, ...seen];
}

function hang(text: SafeText, indent: number, ctx: ViewContext): SafeText[] {
  const pad = spaces(indent);
  return wrapText(text, Math.max(1, ctx.width - indent)).map((row) => joinSafe([pad, row]));
}

/** No key or disabled: nothing is being used, so only a published limit is worth showing. */
function idle(usage: ProviderUsage): boolean {
  return usage.state.kind === "no-key" || usage.state.kind === "disabled";
}

function usageCellOf(row: UsageRow, meter: Meter | undefined, ctx: ViewContext): SafeText {
  if (!meter) return noMeterText(row, ctx);
  if (idle(row.usage)) return limitOnlyText(meter) ?? ui({ en: "—", es: "—" });
  const text = meterText(meter, ctx, quotaOf(row.provider, meter), false);
  return meter.model !== undefined ? joinSafe([text, ctx.theme.style.textMuted(uiFormat({ en: " ({m})", es: " ({m})" }, { m: label(meter.model, MAX_MODEL) }))]) : text;
}

function providerRows(row: UsageRow, ctx: ViewContext): SafeText[] {
  const { usage } = row;
  const meter = headline(usage.meters);
  const usageCell = usageCellOf(row, meter, ctx);
  // Always the provider's display name, as the menu under the panel lists it (never its id): cut to the
  // column when the row is a table row, whole when the provider has two rows to itself.
  const name = ctx.width >= WIDE_PANEL ? label(usage.name, COLUMNS.name - 1) : label(usage.name);
  const reset = resetColumn(row, meter, ctx);
  const indent = 3 + COLUMNS.name;
  const extras = extraLines(row, meter, ctx).flatMap((line) => hang(line, indent, ctx));
  if (ctx.width >= WIDE_PANEL) {
    const state = stateText(usage.state, ctx);
    const fitsColumn = textWidth(state) < COLUMNS.state;
    const first = joinSafe([spaces(3), cell(name, COLUMNS.name), cell(fitsColumn ? state : stateWord(usage.state, ctx), COLUMNS.state), cell(todayText(usage), COLUMNS.today), cell(usageCell, COLUMNS.usage), reset]);
    const fullState = fitsColumn ? [] : hang(state, indent, ctx);
    return [...wrapText(first, ctx.width).map((line, index) => (index === 0 ? line : joinSafe([spaces(indent), line]))), ...fullState, ...extras];
  }
  const today = uiFormat({ en: "today {n}", es: "hoy {n}" }, { n: todayText(usage) });
  const stateAndToday = dotted([stateText(usage.state, ctx), today]);
  // A name wider than its column gets the first row to itself, so the columns under it still line up.
  const head = textWidth(name) < COLUMNS.name
    ? wrapText(joinSafe([spaces(3), cell(name, COLUMNS.name), stateAndToday]), ctx.width).map((line, index) => (index === 0 ? line : joinSafe([spaces(indent), line])))
    : [...hang(name, 3, ctx), ...hang(stateAndToday, indent, ctx)];
  return [...head, ...hang(dotted([usageCell, reset]), indent, ctx), ...extras];
}

/** The state column's word when the full state (with its time and reason) needs its own row. */
function stateWord(state: ProviderState, ctx: ViewContext): SafeText {
  const { style } = ctx.theme;
  switch (state.kind) {
    case "resting":
      return style.warning(ui({ en: "paused", es: "en pausa" }));
    case "exhausted":
      return style.danger(ui({ en: "used up", es: "agotado" }));
    case "attention":
      return style.warning(ui({ en: "needs a look", es: "revisar" }));
    case "ready":
    case "no-key":
    case "not-running":
    case "disabled":
    case "no-local-model":
      return stateText(state, ctx);
    default:
      return unreachable(state);
  }
}

function columnHeader(ctx: ViewContext): SafeText[] {
  const dim = ctx.theme.style.textMuted;
  const base = [spaces(3), cell(ui({ en: "Provider", es: "Proveedor" }), COLUMNS.name), cell(ui({ en: "State", es: "Estado" }), COLUMNS.state), cell(ui({ en: "Today*", es: "Hoy*" }), COLUMNS.today)];
  if (ctx.width < WIDE_PANEL) return [];
  return wrapText(dim(joinSafe([...base, cell(ui({ en: "Usage / limit", es: "Uso / límite" }), COLUMNS.usage), ui({ en: "Reset", es: "Reinicio" })])), ctx.width);
}

/** The footnote sentence (rule 3): also in the short /ayuda, after its own «Cifras de uso:» label. */
export const USAGE_FOOTNOTE = {
  en: "* Counts only what goes through freevibe. Other apps using the same key, account or network spend it too.",
  es: "* Solo cuenta lo que pasa por freevibe. Otras apps con la misma clave, cuenta o red también gastan.",
} as const;

/** The footnote (rule 3) and the legend: shown in /uso and /ayuda uso. */
export function usageFootnote(ctx: ViewContext): SafeText[] {
  return [
    ...indented(ui(USAGE_FOOTNOTE), ctx),
    ...indented(ui({ en: "~ = estimated · ? = unknown", es: "~ = estimado · ? = desconocido" }), ctx),
  ];
}

/**
 * The providers /uso lists (Task 9: "only providers that are ready"): the ones set up and in use, a paused,
 * used-up or needs-a-look one included. No key, disabled, and a local runtime that is not running or has no
 * model are left out: /conectar sets those up.
 */
export function readyUsageRows(rows: readonly UsageRow[]): UsageRow[] {
  return rows.filter(({ usage }) => !["no-key", "disabled", "not-running", "no-local-model"].includes(usage.state.kind));
}

/** Under the table when some providers are not set up: where to connect them, never a «sin clave» row each. */
function connectMoreLine(hidden: number, ctx: ViewContext): SafeText[] {
  if (hidden === 0) return [];
  return indented(ctx.theme.style.textMuted(ui({ en: "Connect more providers with /connect.", es: "Conecta más proveedores con /conectar." })), ctx);
}

/**
 * The /uso table: ready providers only. The privacy warning is not repeated here: it is on the trust card,
 * the first turn of a session, and /privacidad.
 */
export function usagePanelLines(rows: readonly UsageRow[], ctx: ViewContext): SafeText[] {
  const shown = readyUsageRows(rows);
  const empty = shown.length === 0 ? indented(ui({ en: "No provider is ready yet: /connect", es: "Aún no hay ningún proveedor listo: /conectar" }), ctx) : [];
  return [
    ...headerLines(ctx), ...(shown.length > 0 ? columnHeader(ctx) : []), ...shown.flatMap((row) => providerRows(row, ctx)), ...empty,
    ...connectMoreLine(shown.length === 0 ? 0 : rows.length - shown.length, ctx), ...usageFootnote(ctx),
  ];
}

/**
 * The menu under the printed panel: Enter on a provider prints its detail, `r` refreshes, Esc closes.
 * It has no body (the table is committed once by the command), so it is short and never drawn twice.
 */
export function usagePanelPrompt(rows: readonly UsageRow[]): ChoicePrompt<UsageChoice> {
  return {
    title: ui({ en: "Detail per provider", es: "Detalle por proveedor" }),
    body: [],
    maxRows: DETAIL_MENU_ROWS,
    options: readyUsageRows(rows).map((row) => ({ label: label(row.usage.name), value: { kind: "detail", provider: row.usage.provider } })),
    initialIndex: 0,
    cancelValue: { kind: "close" },
    tone: "normal",
    extraKeys: { r: { kind: "refresh" } },
    hint: ui({ en: "↑↓ Enter detail per model · r refresh · Esc close", es: "↑↓ Enter detalle por modelo · r actualizar · Esc cerrar" }),
  };
}

/** Enter on a row: per-model state and meters, today's outcomes, text (tokens), last live reading, limit sources. */
export function usageDetailLines(row: UsageRow, ctx: ViewContext): SafeText[] {
  const { usage, provider } = row;
  const { today } = usage;
  const outcomes = uiFormat({ en: "Today*: {ok} ok · {rl} rate-limited · {f} failed · text {t}", es: "Hoy*: {ok} bien · {rl} con límite (429) · {f} fallidas · texto {t}" }, { ok: ownCount(today.ok), rl: ownCount(today.rateLimited), f: ownCount(today.failed), t: tokensText(today) });
  const models = usage.models.map((item) => {
    const meters = usage.meters.filter((meter) => meter.model === item.model).map((meter) => meterText(meter, ctx, quotaOf(provider, meter), false));
    return dotted([label(item.model, MAX_MODEL), stateText(item.state, ctx), ...meters]);
  });
  const observed = usage.meters.map((meter) => meter.observedAt).filter((at): at is number => at !== undefined);
  const live = observed.length > 0
    ? uiFormat({ en: "Last live reading: {t}", es: "Última lectura en vivo: {t}" }, { t: clock(Math.max(...observed), ctx.timeZone) })
    : uiFormat({ en: "Last live reading: {t}", es: "Última lectura en vivo: {t}" }, { t: unknownMark() });
  const sources = (provider?.quotas ?? []).flatMap((quota) => quota.sources.map((url) => uiFormat({ en: "{q}: {u}", es: "{q}: {u}" }, { q: label(quota.id), u: label(url, 200) })));
  return [
    ...heading(dotted([label(usage.name), stateText(usage.state, ctx)]), ctx),
    ...indented(outcomes, ctx),
    ...models.flatMap((line) => indented(line, ctx)),
    ...indented(live, ctx),
    ...(sources.length > 0 ? [...indented(ui({ en: "Sources of each limit:", es: "Fuente de cada límite:" }), ctx), ...sources.flatMap((line) => indented(line, ctx, spaces(5)))] : []),
  ];
}
