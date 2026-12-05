import { utcDay } from "./event-log.js";
import { isHeaderParser } from "./live-parsers.js";
import { DAY_MS, HOUR_MS, MINUTE_MS, dayStart, monthStart, nextDayStart, nextMonthStart } from "./reset-time.js";
export const EMPTY_TALLY = { requests: 0, ok: 0, rateLimited: 0, failed: 0, promptTokens: 0, completionTokens: 0, tokenReports: 0 };
/** Adds a `req` or `tok` event to a tally; other kinds leave it unchanged. */
export function addToTally(tally, event) {
    if (event.k !== "req" && event.k !== "tok")
        return tally;
    const reported = event.pt !== undefined || event.ct !== undefined;
    const tokens = {
        promptTokens: tally.promptTokens + (event.pt ?? 0),
        completionTokens: tally.completionTokens + (event.ct ?? 0),
        tokenReports: tally.tokenReports + (reported ? 1 : 0),
    };
    if (event.k === "tok")
        return { ...tally, ...tokens };
    return {
        ...tally,
        ...tokens,
        requests: tally.requests + 1,
        ok: tally.ok + (event.o === "ok" ? 1 : 0),
        rateLimited: tally.rateLimited + (event.o === "rate_limited" ? 1 : 0),
        failed: tally.failed + (event.o === "failed" ? 1 : 0),
    };
}
export function sumTallies(tallies) {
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
export function tallyByModel(events, provider, from, to) {
    const result = new Map();
    for (const event of events) {
        if (event.p !== provider || event.t < from || event.t > to || (event.k !== "req" && event.k !== "tok"))
            continue;
        result.set(event.m, addToTally(result.get(event.m) ?? EMPTY_TALLY, event));
    }
    return result;
}
function tallyDaily(daily, provider, fromDay) {
    const result = new Map();
    for (const row of daily) {
        if (row.provider !== provider || row.day < fromDay)
            continue;
        result.set(row.model, sumTallies([result.get(row.model) ?? EMPTY_TALLY, row]));
    }
    return result;
}
const WINDOW_MS = { minute: MINUTE_MS, hour: HOUR_MS, day: DAY_MS };
function rolling(now, length) {
    return { from: now - length, to: now, kind: "rolling", source: "raw", approximate: false };
}
/** The window a quota is counted over at `now`. */
export function quotaWindow(quota, now) {
    const calendarZone = quota.reset.kind === "calendar" ? quota.reset.timeZone : undefined;
    if (quota.window === "minute" || quota.window === "hour")
        return rolling(now, WINDOW_MS[quota.window]);
    if (quota.window === "day") {
        if (!calendarZone)
            return rolling(now, DAY_MS);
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
/**
 * Our own count of a unit from per-model tallies. Token counts are estimates when some answers
 * reported none, and unknown (undefined) when answers exist but none reported tokens: the meter
 * then has no honest number and is left out (rule 4: unknown is never 0).
 */
export function amountFor(unit, tallies, provider) {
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
function neuronEstimate(tallies, provider) {
    let total = 0;
    let priced = 0;
    let answered = 0;
    for (const [model, tally] of tallies) {
        answered += tally.ok;
        const cost = provider.models.find((item) => item.id === model)?.cost;
        if (!cost || tally.tokenReports === 0)
            continue;
        priced += tally.tokenReports;
        total += (tally.promptTokens * cost.perMillionInput + tally.completionTokens * cost.perMillionOutput) / 1_000_000;
    }
    return answered > 0 && priced === 0 ? undefined : { value: Math.round(total), estimate: true };
}
/** Rule 1: a catalog number may be the Y of X/Y only when it is official, unconditional, for this key state and not low confidence. */
export function catalogLimitShown(quota, hasKey) {
    if (quota.basis !== "official-docs" || quota.condition !== undefined || quota.confidence === "low")
        return false;
    if (quota.keyState === "without-key")
        return !hasKey;
    if (quota.keyState === "with-key")
        return hasKey;
    return true;
}
const LIVE_WINDOW_MS = { minute: MINUTE_MS, day: DAY_MS };
/**
 * A live reading still counts when it is newer than one window length, its reset (if any) has not
 * passed, and, for calendar windows, it was observed after the window began (the last reset).
 */
export function isLiveFresh(event, now, range) {
    if (event.t > now || now - event.t >= LIVE_WINDOW_MS[event.window])
        return false;
    if (event.resetsAt !== undefined && event.resetsAt <= now)
        return false;
    return !(range?.kind === "calendar" && event.t < range.from);
}
function filterModels(tallies, models) {
    if (!models)
        return tallies;
    return new Map([...tallies].filter(([model]) => models.includes(model)));
}
function rangeTallies(ctx, range) {
    return range.source === "raw"
        ? tallyByModel(ctx.events, ctx.provider.id, range.from, range.to)
        : tallyDaily(ctx.daily, ctx.provider.id, utcDay(range.from));
}
/** One spec per quota; "each-model" quotas get one per model, busiest first. */
function meterSpecs(ctx) {
    return ctx.provider.quotas.flatMap((quota) => {
        if (quota.counter === "shared")
            return [{ quota }];
        const models = quota.models ?? ctx.provider.models.map((model) => model.id);
        const tallies = rangeTallies(ctx, quotaWindow(quota, ctx.now));
        const used = (model) => tallies.get(model)?.requests ?? 0;
        return [...models].sort((a, b) => used(b) - used(a)).map((model) => ({ quota, model }));
    });
}
/** The pair a live reading sends is usable only when `remaining` does not exceed `limit`. */
export function isLiveConsistent(event) {
    return event.limit === undefined || event.remaining === undefined || event.remaining <= event.limit;
}
/** True when `a` should be kept over `b`: a reading with the provider's `remaining` first, then the newest. */
function preferred(a, b) {
    const aFull = a.remaining !== undefined;
    if (aFull !== (b.remaining !== undefined))
        return aFull;
    if (a.t !== b.t)
        return a.t > b.t;
    return a.parser > b.parser;
}
/**
 * The newest fresh, consistent header/key reading per (parser, unit, window, model). Readings from
 * different parsers are kept apart, so a later limit-only key poll never hides a 429's remaining.
 * Body readings never give a fraction (rule 9).
 */
function freshHeaderReadings(ctx) {
    const newest = new Map();
    for (const event of ctx.events) {
        if (event.k !== "live" || event.p !== ctx.provider.id || !isHeaderParser(event.parser))
            continue;
        if (!isLiveFresh(event, ctx.now) || !isLiveConsistent(event))
            continue;
        const key = `${event.parser}|${event.unit}|${event.window}|${event.m ?? ""}`;
        const current = newest.get(key);
        if (!current || event.t > current.t || (event.t === current.t && preferred(event, current)))
            newest.set(key, event);
    }
    return [...newest.values()];
}
function shapeFits(specs, reading) {
    return specs.filter((spec) => spec.quota.unit === reading.unit && spec.quota.window === reading.window && (spec.model === undefined || spec.model === reading.m));
}
/**
 * A reading belongs to the quota whose catalog number it confirms. Only a reading with the
 * provider's own `remaining` may stand in for the first quota of its shape; a limit alone never
 * becomes another quota's Y. A reading observed before its quota's last reset is dropped (§8.2),
 * never shown elsewhere. A reading no quota has the shape of shows on its own, rolling.
 */
function placeReading(ctx, specs, reading) {
    const fits = shapeFits(specs, reading);
    const leftoverKey = `live-${reading.unit}-${reading.window}|${reading.m ?? ""}`;
    if (fits.length === 0)
        return { kind: "leftover", key: leftoverKey };
    const target = fits.find((spec) => spec.quota.limit === reading.limit) ?? (reading.remaining !== undefined ? fits[0] : undefined);
    const basis = target ?? fits[0];
    if (!basis || !isLiveFresh(reading, ctx.now, quotaWindow(basis.quota, ctx.now)))
        return { kind: "drop" };
    return target ? { kind: "spec", spec: target } : { kind: "leftover", key: leftoverKey, basis };
}
/** Places every reading; when several land on one meter, the preferred one wins and the rest are dropped. */
function assignReadings(ctx, specs, readings) {
    const assigned = new Map();
    const leftover = new Map();
    for (const reading of readings) {
        const placement = placeReading(ctx, specs, reading);
        if (placement.kind === "spec") {
            const current = assigned.get(placement.spec);
            if (!current || preferred(reading, current))
                assigned.set(placement.spec, reading);
        }
        else if (placement.kind === "leftover") {
            const current = leftover.get(placement.key)?.reading;
            if (!current || preferred(reading, current))
                leftover.set(placement.key, { reading, ...(placement.basis ? { basis: placement.basis } : {}) });
        }
    }
    return { assigned, leftover: [...leftover.values()] };
}
/** The numbers of a meter, or undefined when its used count is unknown. */
function liveParts(live, ownUsed) {
    const own = ownUsed && { used: ownUsed.value, usedBasis: ownUsed.estimate ? "estimate" : "freevibe-only" };
    if (!live || !isLiveConsistent(live))
        return own;
    const limit = live.limit !== undefined ? { limit: live.limit, limitBasis: "live" } : {};
    const remaining = live.remaining !== undefined ? { remaining: live.remaining } : {};
    const used = live.limit !== undefined && live.remaining !== undefined ? { used: live.limit - live.remaining, usedBasis: "live" } : own;
    return used && { ...used, ...limit, ...remaining, observedAt: live.t };
}
/** The provider's reset from a header wins; else the catalog's documented calendar reset; else none. */
function resetOf(live, range) {
    if (live?.resetsAt !== undefined)
        return { resetsAt: live.resetsAt, resetBasis: "header" };
    return range.resetsAt !== undefined ? { resetsAt: range.resetsAt, resetBasis: "catalog-calendar" } : {};
}
function specMeter(ctx, spec, live) {
    const { quota } = spec;
    const range = quotaWindow(quota, ctx.now);
    const models = spec.model !== undefined ? [spec.model] : quota.models;
    const own = amountFor(quota.unit, filterModels(rangeTallies(ctx, range), models), ctx.provider);
    const ownUsed = own && range.approximate ? { ...own, estimate: true } : own;
    const parts = liveParts(live, ownUsed);
    if (!parts)
        return undefined;
    const catalogLimit = parts.limit === undefined && catalogLimitShown(quota, ctx.hasKey) ? { limit: quota.limit, limitBasis: "catalog" } : {};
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
function leftoverMeter(ctx, reading, basis) {
    const range = basis ? quotaWindow(basis.quota, ctx.now) : rolling(ctx.now, LIVE_WINDOW_MS[reading.window]);
    const models = basis ? (basis.model !== undefined ? [basis.model] : basis.quota.models) : reading.m !== undefined ? [reading.m] : undefined;
    const own = amountFor(reading.unit, filterModels(rangeTallies(ctx, range), models), ctx.provider);
    const parts = liveParts(reading, own && range.approximate ? { ...own, estimate: true } : own);
    if (!parts)
        return undefined;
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
export function buildMeters(ctx) {
    const specs = meterSpecs(ctx);
    const { assigned, leftover } = assignReadings(ctx, specs, freshHeaderReadings(ctx));
    const meters = [
        ...specs.map((spec) => specMeter(ctx, spec, assigned.get(spec))),
        ...leftover.filter((item) => item.reading.limit !== undefined).map((item) => leftoverMeter(ctx, item.reading, item.basis)),
    ];
    return meters.filter((meter) => meter !== undefined);
}
