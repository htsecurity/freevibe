import { isRecord } from "../project/wire-check.js";
import { statusOf } from "./wire.js";
export const sources = ["codex", "claude", "agy", "grok", "opencode", "muse", "gateway"];
export const tools = ["codex", "claude"];
export const bands = ["session", "week"];
const value = (n) => typeof n === "number" && Number.isFinite(n) && n >= 0;
const int = (n) => value(n) && Number.isSafeInteger(n);
const stamp = (n) => int(n) && n > 0 && n <= 32_503_680_000_000;
const pct = (n) => Math.round(n * 100) / 100;
export function pair(v) {
    if (!isRecord(v))
        return false;
    if (v.report !== undefined && v.report !== true)
        return false;
    return [...bands, "fable", "opus", "sonnet"].every(k => {
        const band = v[k];
        if (band === undefined)
            return true;
        return isRecord(band) && value(band.used) && band.used <= 100 && int(band.minutes) && band.minutes > 0 &&
            (k === "session" ? band.minutes <= 1440 : band.minutes === 10080) && stamp(band.at) && (band.reset === undefined || stamp(band.reset));
    });
}
export function panelOf(v) {
    if (!isRecord(v) || !isRecord(v.limits) || !stamp(v.at))
        return;
    const accounts = statusOf(v.accounts);
    const { codex, claude } = v.limits;
    if (!accounts || !pair(codex) || !pair(claude))
        return;
    return { accounts, at: v.at, limits: { codex: accounts.codex === "ready" ? codex : {}, claude: accounts.claude === "ready" ? claude : {} } };
}
export function historyOf(v, period) {
    if (!isRecord(v) || v.days !== period || typeof v.partial !== "boolean" || !stamp(v.now))
        return;
    const data = v.data;
    if (!isRecord(data))
        return;
    const size = period === 1 ? 24 : period;
    if (!sources.every(key => {
        const t = data[key];
        return isRecord(t) && int(t.input) && int(t.output) && int(t.cached) && t.input >= t.cached &&
            int(t.reports) && int(t.priced) && t.priced <= t.reports && value(t.usd) &&
            (t.unmetered === undefined || ((key === "agy" || key === "grok" || key === "opencode" || key === "muse") && int(t.unmetered))) &&
            ((key !== "agy" && key !== "grok" && key !== "opencode" && key !== "muse") || t.priced === 0 && t.usd === 0) &&
            (t.guardian === undefined || ((key === "claude" || key === "codex") && isRecord(t.guardian) &&
                int(t.guardian.reports) && t.guardian.reports <= t.reports && int(t.guardian.tokens) && t.guardian.tokens <= t.input + t.output &&
                int(t.guardian.priced) && t.guardian.priced <= t.priced && t.guardian.priced <= t.guardian.reports &&
                value(t.guardian.usd) && t.guardian.usd <= t.usd)) &&
            Array.isArray(t.tokens) && t.tokens.length === size && t.tokens.every(int) &&
            Array.isArray(t.cost) && t.cost.length === size && t.cost.every(value);
    }))
        return;
    return { days: period, now: v.now, partial: v.partial, data: data };
}
export function gauge(v, used, now) {
    if (!v)
        return { status: "missing" };
    const { reset, minutes, at } = v;
    const left = pct(100 - v.used);
    const span = minutes * 60_000;
    if (at > now + 5_000 || (reset !== undefined && reset <= now) || at + span <= now)
        return { status: "expired" };
    const pace = reset && reset - now <= span ? (reset - now) * 100 / span : undefined;
    return { status: now - at >= 900_000 ? "stale" : "fresh", reset, left, percent: used ? pct(v.used) : left,
        pace: pace === undefined ? undefined : pct(used ? 100 - pace : pace) };
}
export function countdown(ms) {
    const min = Math.max(1, Math.ceil(ms / 60_000));
    const days = Math.floor(min / 1440);
    const hours = Math.floor(min % 1440 / 60);
    const minutes = min % 60;
    if (days)
        return days + "d" + (hours ? " " + hours + "h" : "");
    return [hours ? hours + "h" : "", minutes ? minutes + "m" : ""].filter(Boolean).join(" ");
}
export function sample(now) {
    const w = (used, minutes, left) => ({ used, minutes, at: now, reset: now + 60_000 * left });
    return { at: now, accounts: { codex: "ready", claude: "ready" },
        limits: { codex: { session: w(100, 300, 170), week: w(58, 10080, 9000) }, claude: { session: w(0, 300, 285), week: w(36, 10080, 5940) } } };
}
export function exampleHistory(days, now) {
    const series = (scale) => Array.from({ length: days === 1 ? 24 : days }, (_, i) => Math.round((8 + Math.sin(i * 2.35 + scale) * 5 + 3 * (i % 3)) * scale));
    const entry = (n, pricing) => {
        const tokens = series(n);
        const total = tokens.reduce((s, v) => s + v, 0);
        const input = Math.round(total * .73);
        const cost = tokens.map(v => v * pricing / 1e6);
        return { input, output: total - input, cached: Math.round(total * .28), usd: cost.reduce((s, v) => s + v, 0), reports: days * 5,
            priced: pricing ? days * 5 : 0, cost, tokens };
    };
    const codex = entry(1457, 0), claude = entry(920, 11);
    codex.guardian = { reports: days, tokens: Math.round((codex.input + codex.output) * .32), priced: 0, usd: 0 };
    claude.guardian = { reports: days, tokens: Math.round((claude.input + claude.output) * .21), priced: days, usd: claude.usd * .21 };
    return { days, now, partial: false, data: { codex, claude, agy: entry(341, 0), grok: entry(616, 0), opencode: entry(90, 0), muse: entry(78, 0), gateway: entry(306, 4) } };
}
/** A short-lived hint only. Example values must never influence a real chat, button or delivery. */
let recent;
export function rememberPanel(value) { recent = value; }
export function lowQuota(who, now = Date.now()) {
    const data = recent;
    if (!data || data.accounts[who] !== "ready")
        return;
    const found = bands.flatMap(key => {
        const v = data.limits[who][key];
        const g = gauge(v, false, now);
        return v && g.status === "fresh" && g.left <= 15 ? [{ key, left: g.left, at: v.at, reset: g.reset }] : [];
    });
    return found.sort((a, b) => a.left - b.left)[0];
}
