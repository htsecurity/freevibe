/**
 * `freevibe -p … --max-requests N --max-time 3h`: bounds for a headless run, ported from the Codex
 * sandbox runner's sandboxLimits (same ranges). Unlike Codex, an absent flag means no bound, so a plain
 * `-p` run behaves as before.
 */
const MINUTE_MS = 60_000;
export const MIN_REQUESTS = 10;
export const MAX_REQUESTS = 1_000;
export const MIN_MINUTES = 15;
export const MAX_MINUTES = 12 * 60;
function parseRequests(raw) {
    if (typeof raw !== "string" || !/^\d+$/u.test(raw))
        return undefined;
    const value = Number(raw);
    return Number.isSafeInteger(value) && value >= MIN_REQUESTS && value <= MAX_REQUESTS ? value : undefined;
}
function parseMinutes(raw) {
    const match = typeof raw === "string" ? /^(\d+)([mh])$/u.exec(raw) : null;
    if (!match?.[1])
        return undefined;
    const minutes = Number(match[1]) * (match[2] === "h" ? 60 : 1);
    return Number.isSafeInteger(minutes) && minutes >= MIN_MINUTES && minutes <= MAX_MINUTES ? minutes : undefined;
}
/** The flags' values (as parseArgs gives them); undefined when either is out of range or malformed. */
export function parseRunLimits(requests, time) {
    const maxRequests = requests === undefined ? undefined : parseRequests(requests);
    const minutes = time === undefined ? undefined : parseMinutes(time);
    if ((requests !== undefined && maxRequests === undefined) || (time !== undefined && minutes === undefined))
        return undefined;
    return {
        ...(maxRequests === undefined ? {} : { maxRequests }),
        ...(minutes === undefined ? {} : { durationMs: minutes * MINUTE_MS }),
    };
}
