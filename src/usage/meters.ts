import type { Provider, Quota } from "../catalog/schema.js";
import { utcDay } from "./event-log.js";
import { isHeaderParser } from "./live-parsers.js";
import { DAY_MS, HOUR_MS, MINUTE_MS, dayStart, monthStart, nextDayStart, nextMonthStart } from "./reset-time.js";
import type { Meter, QuotaUnit, UsageEvent } from "./types.js";

/**
 * Meters (spec §8.2), pure. Windows come from timestamps: rolling 60 s, rolling 60 min, a calendar
 * day in the quota's zone, rolling 24 h for day quotas whose reset is rolling or unpublished, the
 * calendar month, or the last 30 UTC days. Which number wins: a fresh live value, then the catalog
 * quota with our own count, then our own count alone (§8.2, §8.4).
 */

/** Counters over a set of events. `tokenReports` = answers that reported token counts. */
export interface Tally {
  readonly requests: number;
  readonly ok: number;
  readonly rateLimited: number;
  readonly failed: number;
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly tokenReports: number;
}

/** Per (UTC day, provider, model) counters, kept 35 days for monthly windows. */
export interface DailyAggregate extends Tally {
  readonly day: string;
  readonly provider: string;
  readonly model: string;
}

export const EMPTY_TALLY: Tally = { requests: 0, ok: 0, rateLimited: 0, failed: 0, promptTokens: 0, completionTokens: 0, tokenReports: 0 };

type LiveEvent = Extract<UsageEvent, { k: "live" }>;

/** Adds a `req` or `tok` event to a tally; other kinds leave it unchanged. */
export function addToTally(tally: Tally, event: UsageEvent): Tally {
  if (event.k !== "req" && event.k !== "tok") return tally;
  const reported = event.pt !== undefined || event.ct !== undefined;
  const tokens = {
    promptTokens: tally.promptTokens + (event.pt ?? 0),
    completionTokens: tally.completionTokens + (event.ct ?? 0),
    tokenReports: tally.tokenReports + (reported ? 1 : 0),
  };
  if (event.k === "tok") return { ...tally, ...tokens };
  return {
    ...tally,
    ...tokens,
    requests: tally.requests + 1,
    ok: tally.ok + (event.o === "ok" ? 1 : 0),
    rateLimited: tally.rateLimited + (event.o === "rate_limited" ? 1 : 0),
    failed: tally.failed + (event.o === "failed" ? 1 : 0),
  };
}

export function sumTallies(tallies: Iterable<Tally>): Tally {
  let total = EMPTY_TALLY;
  for (const tally of tallies) {
    total = {
      requests: total.requests + tally.requests,
      ok: total.ok + tally.ok,
      rateLimited: total.rateLimited + tally.rateLimited,
      failed: total.failed + tally.failed,
      promptTokens: total.promptTokens + tally.promptTokens,
      completionTokens: total.completionTokens + tally.completionTokens,
      tokenReports: total.tokenReports + tally.tokenReports,
    };
  }
  return total;
}

/** Per-model tallies of one provider's raw events with `from <= t <= to`. */
export function tallyByModel(events: readonly UsageEvent[], provider: string, from: number, to: number): ReadonlyMap<string, Tally> {
  const result = new Map<string, Tally>();
  for (const event of events) {
    if (event.p !== provider || event.t < from || event.t > to || (event.k !== "req" && event.k !== "tok")) continue;
    result.set(event.m, addToTally(result.get(event.m) ?? EMPTY_TALLY, event));
  }
  return result;
}

function tallyDaily(daily: readonly DailyAggregate[], provider: string, fromDay: string): ReadonlyMap<string, Tally> {
  const result = new Map<string, Tally>();
  for (const row of daily) {
    if (row.provider !== provider || row.day < fromDay) continue;
    result.set(row.model, sumTallies([result.get(row.model) ?? EMPTY_TALLY, row]));
  }
  return result;
}

export interface WindowRange {
  readonly from: number;
  readonly to: number;
  readonly kind: "calendar" | "rolling";
  /** A calendar reset from the catalog's documented rule. */
  readonly resetsAt?: number;
  /** Monthly windows are counted from per-UTC-day aggregates. */
  readonly source: "raw" | "daily";
  /** True when the daily aggregates cannot match the window's edge exactly (a non-UTC month). */
  readonly approximate: boolean;
}

const WINDOW_MS: Readonly<Record<"minute" | "hour" | "day", number>> = { minute: MINUTE_MS, hour: HOUR_MS, day: DAY_MS };

function rolling(now: number, length: number): WindowRange {
  return { from: now - length, to: now, kind: "rolling", source: "raw", approximate: false };
}

/** The window a quota is counted over at `now`. */
export function quotaWindow(quota: Pick<Quota, "window" | "reset">, now: number): WindowRange {
  const calendarZone = quota.reset.kind === "calendar" ? quota.reset.timeZone : undefined;
  if (quota.window === "minute" || quota.window === "hour") return rolling(now, WINDOW_MS[quota.window]);
  if (quota.window === "day") {
    if (!calendarZone) return rolling(now, DAY_MS);
    return { from: dayStart(now, calendarZone), to: now, kind: "calendar", resetsAt: nextDayStart(now, calendarZone), source: "raw", approximate: false };
  }
  if (!calendarZone) {
    const from = Date.parse(`${utcDay(now - 29 * DAY_MS)}T00:00:00Z`);
    return { from, to: now, kind: "rolling", source: "daily", approximate: false };
  }
  return {
    from: monthStart(now, calendarZone),
    to: now,
    kind: "calendar",
    resetsAt: nextMonthStart(now, calendarZone),
    source: "daily",
    approximate: calendarZone !== "UTC",
  };
}

interface Amount {
  readonly value: number;
  readonly estimate: boolean;
}

/**
 * Our own count of a unit from per-model tallies. Token counts are estimates when some answers
 * reported none, and unknown (undefined) when answers exist but none reported tokens: the meter
 * then has no honest number and is left out (rule 4: unknown is never 0).
 */
export function amountFor(unit: QuotaUnit, tallies: ReadonlyMap<string, Tally>, provider: Pick<Provider, "models">): Amount | undefined {
  const total = sumTallies(tallies.values());
  const missingTokens = total.ok > total.tokenReports;
  const tokensUnknown = total.ok > 0 && total.tokenReports === 0;
  switch (unit) {
    case "requests":
    case "calls":
      return { value: total.requests, estimate: false };
    case "tokens":
      return tokensUnknown ? undefined : { value: total.promptTokens + total.completionTokens, estimate: missingTokens };
    case "input-tokens":
      return tokensUnknown ? undefined : { value: total.promptTokens, estimate: missingTokens };
    case "output-tokens":
      return tokensUnknown ? undefined : { value: total.completionTokens, estimate: missingTokens };
    case "neurons":
      return neuronEstimate(tallies, provider);
  }
}

/**
 * Neurons from token counts and each model's published cost: always an estimate (§8.4 rule 4).
 * Unknown when there were answers but none of them can be priced (no tokens or no cost).
 */
function neuronEstimate(tallies: ReadonlyMap<string, Tally>, provider: Pick<Provider, "models">): Amount | undefined {
  let total = 0;
  let priced = 0;
  let answered = 0;
  for (const [model, tally] of tallies) {
    answered += tally.ok;
    const cost = provider.models.find((item) => item.id === model)?.cost;
    if (!cost || tally.tokenReports === 0) continue;
    priced += tally.tokenReports;
    total += (tally.promptTokens * cost.perMillionInput + tally.completionTokens * cost.perMillionOutput) / 1_000_000;
  }
  return answered > 0 && priced === 0 ? undefined : { value: Math.round(total), estimate: true };
}

/** Rule 1: a catalog number may be the Y of X/Y only when it is official, unconditional, for this key state and not low confidence. */
export function catalogLimitShown(quota: Quota, hasKey: boolean): boolean {
  if (quota.basis !== "official-docs" || quota.condition !== undefined || quota.confidence === "low") return false;
  if (quota.keyState === "without-key") return !hasKey;
  if (quota.keyState === "with-key") return hasKey;
  return true;
}

const LIVE_WINDOW_MS: Readonly<Record<"minute" | "day", number>> = { minute: MINUTE_MS, day: DAY_MS };

/**
 * A live reading still counts when it is newer than one window length, its reset (if any) has not
 * passed, and, for calendar windows, it was observed after the window began (the last reset).
 */
export function isLiveFresh(event: LiveEvent, now: number, range?: Pick<WindowRange, "from" | "kind">): boolean {
  if (event.t > now || now - event.t >= LIVE_WINDOW_MS[event.window]) return false;
  if (event.resetsAt !== undefined && event.resetsAt <= now) return false;
  return !(range?.kind === "calendar" && event.t < range.from);
}

export interface MeterContext {
  readonly provider: Pick<Provider, "id" | "models" | "quotas">;
  readonly hasKey: boolean;
  /** Raw events of the last 48 h (any provider). */
  readonly events: readonly UsageEvent[];
  readonly daily: readonly DailyAggregate[];
  readonly now: number;
}

interface MeterSpec {
  readonly quota: Quota;
  readonly model?: string;
}

function filterModels(tallies: ReadonlyMap<string, Tally>, models: readonly string[] | undefined): ReadonlyMap<string, Tally> {
  if (!models) return tallies;
  return new Map([...tallies].filter(([model]) => models.includes(model)));
}

function rangeTallies(ctx: MeterContext, range: WindowRange): ReadonlyMap<string, Tally> {
  return range.source === "raw"
    ? tallyByModel(ctx.events, ctx.provider.id, range.from, range.to)
    : tallyDaily(ctx.daily, ctx.provider.id, utcDay(range.from));
}

/** One spec per quota; "each-model" quotas get one per model, busiest first. */
function meterSpecs(ctx: MeterContext): MeterSpec[] {
  return ctx.provider.quotas.flatMap((quota): MeterSpec[] => {
    if (quota.counter === "shared") return [{ quota }];
    const models = quota.models ?? ctx.provider.models.map((model) => model.id);
    const tallies = rangeTallies(ctx, quotaWindow(quota, ctx.now));
    const used = (model: string): number => tallies.get(model)?.requests ?? 0;
    return [...models].sort((a, b) => used(b) - used(a)).map((model) => ({ quota, model }));
  });
}

/** The pair a live reading sends is usable only when `remaining` does not exceed `limit`. */
export function isLiveConsistent(event: Pick<LiveEvent, "limit" | "remaining">): boolean {
  return event.limit === undefined || event.remaining === undefined || event.remaining <= event.limit;
}

/** True when `a` should be kept over `b`: a reading with the provider's `remaining` first, then the newest. */
function preferred(a: LiveEvent, b: LiveEvent): boolean {
  const aFull = a.remaining !== undefined;
  if (aFull !== (b.remaining !== undefined)) return aFull;
  if (a.t !== b.t) return a.t > b.t;
  return a.parser > b.parser;
}

/**
 * The newest fresh, consistent header/key reading per (parser, unit, window, model). Readings from
 * different parsers are kept apart, so a later limit-only key poll never hides a 429's remaining.
 * Body readings never give a fraction (rule 9).
 */
function freshHeaderReadings(ctx: MeterContext): LiveEvent[] {
  const newest = new Map<string, LiveEvent>();
  for (const event of ctx.events) {
    if (event.k !== "live" || event.p !== ctx.provider.id || !isHeaderParser(event.parser)) continue;
    if (!isLiveFresh(event, ctx.now) || !isLiveConsistent(event)) continue;
    const key = `${event.parser}|${event.unit}|${event.window}|${event.m ?? ""}`;
    const current = newest.get(key);
    if (!current || event.t > current.t || (event.t === current.t && preferred(event, current))) newest.set(key, event);
  }
  return [...newest.values()];
}

/** Where a reading goes: a catalog quota's meter, a meter of its own (`basis` = whose window it counts over), or nowhere. */
type Placement =
  | { readonly kind: "spec"; readonly spec: MeterSpec }
  | { readonly kind: "leftover"; readonly key: string; readonly basis?: MeterSpec }
  | { readonly kind: "drop" };

function shapeFits(specs: readonly MeterSpec[], reading: LiveEvent): MeterSpec[] {
  return specs.filter(
    (spec) => spec.quota.unit === reading.unit && spec.quota.window === reading.window && (spec.model === undefined || spec.model === reading.m),
  );
}

/**
 * A reading belongs to the quota whose catalog number it confirms. Only a reading with the
 * provider's own `remaining` may stand in for the first quota of its shape; a limit alone never
 * becomes another quota's Y. A reading observed before its quota's last reset is dropped (§8.2),
 * never shown elsewhere. A reading no quota has the shape of shows on its own, rolling.
 */
function placeReading(ctx: MeterContext, specs: readonly MeterSpec[], reading: LiveEvent): Placement {
  const fits = shapeFits(specs, reading);
  const leftoverKey = `live-${reading.unit}-${reading.window}|${reading.m ?? ""}`;
  if (fits.length === 0) return { kind: "leftover", key: leftoverKey };
  const target = fits.find((spec) => spec.quota.limit === reading.limit) ?? (reading.remaining !== undefined ? fits[0] : undefined);
  const basis = target ?? fits[0];
  if (!basis || !isLiveFresh(reading, ctx.now, quotaWindow(basis.quota, ctx.now))) return { kind: "drop" };
  return target ? { kind: "spec", spec: target } : { kind: "leftover", key: leftoverKey, basis };
}

interface Assignment {
  readonly assigned: ReadonlyMap<MeterSpec, LiveEvent>;
  readonly leftover: readonly { readonly reading: LiveEvent; readonly basis?: MeterSpec }[];
}

/** Places every reading; when several land on one meter, the preferred one wins and the rest are dropped. */
function assignReadings(ctx: MeterContext, specs: readonly MeterSpec[], readings: readonly LiveEvent[]): Assignment {
  const assigned = new Map<MeterSpec, LiveEvent>();
  const leftover = new Map<string, { reading: LiveEvent; basis?: MeterSpec }>();
  for (const reading of readings) {
    const placement = placeReading(ctx, specs, reading);
    if (placement.kind === "spec") {
      const current = assigned.get(placement.spec);
      if (!current || preferred(reading, current)) assigned.set(placement.spec, reading);
    } else if (placement.kind === "leftover") {
      const current = leftover.get(placement.key)?.reading;
      if (!current || preferred(reading, current)) leftover.set(placement.key, { reading, ...(placement.basis ? { basis: placement.basis } : {}) });
    }
  }
  return { assigned, leftover: [...leftover.values()] };
}

type MeterNumbers = Pick<Meter, "used" | "usedBasis" | "limit" | "limitBasis" | "remaining" | "observedAt">;

/** The numbers of a meter, or undefined when its used count is unknown. */
function liveParts(live: LiveEvent | undefined, ownUsed: Amount | undefined): MeterNumbers | undefined {
  const own = ownUsed && { used: ownUsed.value, usedBasis: ownUsed.estimate ? ("estimate" as const) : ("freevibe-only" as const) };
  if (!live || !isLiveConsistent(live)) return own;
  const limit = live.limit !== undefined ? { limit: live.limit, limitBasis: "live" as const } : {};
  const remaining = live.remaining !== undefined ? { remaining: live.remaining } : {};
  const used = live.limit !== undefined && live.remaining !== undefined ? { used: live.limit - live.remaining, usedBasis: "live" as const } : own;
  return used && { ...used, ...limit, ...remaining, observedAt: live.t };
}

/** The provider's reset from a header wins; else the catalog's documented calendar reset; else none. */
function resetOf(live: LiveEvent | undefined, range: WindowRange): Pick<Meter, "resetsAt" | "resetBasis"> {
  if (live?.resetsAt !== undefined) return { resetsAt: live.resetsAt, resetBasis: "header" };
  return range.resetsAt !== undefined ? { resetsAt: range.resetsAt, resetBasis: "catalog-calendar" } : {};
}

function specMeter(ctx: MeterContext, spec: MeterSpec, live: LiveEvent | undefined): Meter | undefined {
  const { quota } = spec;
  const range = quotaWindow(quota, ctx.now);
  const models = spec.model !== undefined ? [spec.model] : quota.models;
  const own = amountFor(quota.unit, filterModels(rangeTallies(ctx, range), models), ctx.provider);
  const ownUsed = own && range.approximate ? { ...own, estimate: true } : own;
  const parts = liveParts(live, ownUsed);
  if (!parts) return undefined;
  const catalogLimit = parts.limit === undefined && catalogLimitShown(quota, ctx.hasKey) ? { limit: quota.limit, limitBasis: "catalog" as const } : {};
  return {
    quotaId: quota.id,
    unit: quota.unit,
    window: quota.window,
    ...(spec.model !== undefined ? { model: spec.model } : {}),
    ...parts,
    ...catalogLimit,
    counted: { from: range.from, to: range.to, kind: range.kind },
    ...resetOf(live, range),
    sharedScope: quota.scope !== "key",
  };
}

/**
 * A live reading no catalog quota confirms still shows, as the provider sent it. With a `basis`
 * (a quota of the same shape) X is counted exactly as that quota counts it, so the two never
 * disagree; without one, over the rolling window the reading names.
 */
function leftoverMeter(ctx: MeterContext, reading: LiveEvent, basis: MeterSpec | undefined): Meter | undefined {
  const range = basis ? quotaWindow(basis.quota, ctx.now) : rolling(ctx.now, LIVE_WINDOW_MS[reading.window]);
  const models = basis ? (basis.model !== undefined ? [basis.model] : basis.quota.models) : reading.m !== undefined ? [reading.m] : undefined;
  const own = amountFor(reading.unit, filterModels(rangeTallies(ctx, range), models), ctx.provider);
  const parts = liveParts(reading, own && range.approximate ? { ...own, estimate: true } : own);
  if (!parts) return undefined;
  return {
    quotaId: `live-${reading.unit}-${reading.window}`,
    unit: reading.unit,
    window: reading.window,
    ...(reading.m !== undefined ? { model: reading.m } : {}),
    ...parts,
    counted: { from: range.from, to: range.to, kind: range.kind },
    ...resetOf(reading, range),
    sharedScope: basis ? basis.quota.scope !== "key" : true,
  };
}

/** Every meter for one provider at `ctx.now`. A meter whose used count is unknown is left out (rule 4). */
export function buildMeters(ctx: MeterContext): Meter[] {
  const specs = meterSpecs(ctx);
  const { assigned, leftover } = assignReadings(ctx, specs, freshHeaderReadings(ctx));
  const meters = [
    ...specs.map((spec) => specMeter(ctx, spec, assigned.get(spec))),
    ...leftover.filter((item) => item.reading.limit !== undefined).map((item) => leftoverMeter(ctx, item.reading, item.basis)),
  ];
  return meters.filter((meter): meter is Meter => meter !== undefined);
}
