export const record = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const percent = (v) => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 100;
function reading(used, minutes, reset, at) {
    if (!percent(used) || typeof minutes !== "number" || !Number.isSafeInteger(minutes) || minutes <= 0 || minutes > 60 * 24 * 365 ||
        !Number.isSafeInteger(at) || at <= 0)
        return;
    // Providers document Unix seconds. Never promote a duration or millisecond value to an epoch.
    if (typeof reset === "number" && Number.isSafeInteger(reset) && reset > 0 && reset <= 32_503_680_000)
        return { used, minutes, reset: reset * 1000, at };
    return { used, minutes, at };
}
function pair(session, week) {
    return session || week ? { ...(session ? { session } : {}), ...(week ? { week } : {}) } : undefined;
}
export function codexBalances(reply, now = Date.now()) {
    if (!record(reply))
        return;
    const keyed = record(reply.rateLimitsByLimitId) ? reply.rateLimitsByLimitId.codex : undefined;
    const main = record(keyed) ? keyed : reply.rateLimits;
    if (!record(main) || (main.limitId != null && main.limitId !== "codex"))
        return;
    let session, week;
    for (const w of [main.primary, main.secondary]) {
        if (!record(w))
            continue;
        const value = reading(w.usedPercent, w.windowDurationMins, w.resetsAt, now);
        if (value && value.minutes === 10080)
            week = value;
        else if (value && value.minutes <= 1440)
            session = value;
    }
    return pair(session, week);
}
/** Claude Code's documented status line input. Ignore everything outside rate_limits. */
export function claudeBalances(input, now = Date.now()) {
    if (!record(input) || !record(input.rate_limits))
        return;
    const part = (value, mins) => record(value) ? reading(value.used_percentage, mins, value.resets_at, now) : undefined;
    return pair(part(input.rate_limits.five_hour, 300), part(input.rate_limits.seven_day, 10080));
}
/** Some clients only report a rate-limit event. Never infer the window or unit from a reset time. */
export function claudeEvent(input, now = Date.now()) {
    const full = claudeBalances(input, now);
    if (full)
        return full;
    if (!record(input) || input.type !== "rate_limit_event" || !record(input.rate_limit_info))
        return;
    const info = input.rate_limit_info;
    if (!["allowed", "allowed_warning", "rejected"].some(v => v === info.status))
        return;
    if (typeof info.utilization !== "number" || info.utilization > 1 || info.utilization < 0)
        return;
    const percent = Math.round(info.utilization * 10000) / 100;
    if (info.rateLimitType === "five_hour")
        return pair(reading(percent, 300, info.resetsAt, now));
    if (info.rateLimitType === "seven_day")
        return pair(undefined, reading(percent, 10080, info.resetsAt, now));
    return;
}
export function localBalances(v, now = Date.now()) {
    if (!record(v))
        return;
    const part = (obj, mode) => {
        if (!record(obj) || typeof obj.at !== "number" || obj.at > now + 5_000 || obj.at < now - 8 * 86_400_000 ||
            (mode === "week" ? obj.minutes !== 10080 : typeof obj.minutes !== "number" || obj.minutes > 1440))
            return;
        return reading(obj.used, obj.minutes, typeof obj.reset === "number" ? obj.reset / 1000 : undefined, obj.at);
    };
    return pair(part(v.session, "session"), part(v.week, "week"));
}
export function newer(...limits) {
    const values = {};
    for (const entry of limits)
        if (entry)
            for (const key of ["session", "week"]) {
                const value = entry[key];
                if (value && value.at >= (values[key]?.at ?? 0))
                    values[key] = value;
            }
    return values;
}
