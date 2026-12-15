import { acpAccess, acpPath } from "./acp-client.js";
import { run } from "./process.js";
import { museAcpDisabled, museReading, readMuse } from "./muse.js";
import { record } from "./limits.js";
const scalar = (value, max) => typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= max;
const periodOf = (v) => {
    const label = typeof v === "string" ? v.toLowerCase().replace(/[^a-z0-9]/gu, "") : "";
    if (["weekly", "week", "7d", "7days", "oneweek"].includes(label))
        return "week";
    if (["5h", "5hours", "fivehours", "fivehour", "5hour"].includes(label))
        return "five";
    if (["day", "daily", "oneday", "24h"].includes(label))
        return "day";
    return ["month", "monthly"].includes(label) ? "month" : "other";
};
const resetAt = (v) => {
    if (typeof v !== "string" || !/^20\d\d-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/u.test(v))
        return undefined;
    const stamp = Date.parse(v);
    return Number.isFinite(stamp) ? stamp : undefined;
};
/** Only model families and official, bounded numeric fields cross the local HTTP boundary.
 * Ignore names, IDs, response text, user profile, plan string and payment settings. */
export function parseAcpUsage(who, raw) {
    if (who === "muse")
        return museReading(raw).limits;
    if (who === "opencode")
        return [];
    if (!record(raw))
        return [];
    if (who === "grok") {
        if (raw.status !== "ok" || !scalar(raw.usedPercent, 100))
            return [];
        return [{ group: "Grok", period: periodOf(raw.period), left: 100 - raw.usedPercent, reset: resetAt(raw.resetsAt) }];
    }
    if (raw.status !== "SUCCESS" || !record(raw.command) || raw.command.name !== "usage" || !record(raw.command.data))
        return [];
    const all = raw.command.data.groups;
    if (!Array.isArray(all))
        return [];
    const limits = [];
    for (const entry of all.slice(0, 12)) {
        if (!record(entry) || !Array.isArray(entry.buckets))
            continue;
        const label = typeof entry.name === "string" ? entry.name : "";
        const families = ["Gemini", "Claude", "GPT"].filter(s => label.toLowerCase().includes(s.toLowerCase()));
        const group = families.length ? families.join(" + ") : "Google";
        for (const bucket of entry.buckets.slice(0, 8)) {
            if (!record(bucket))
                continue;
            const item = { group, period: periodOf(bucket.window), reset: resetAt(bucket.reset_time) };
            if (scalar(bucket.remaining_fraction, 1))
                item.left = bucket.remaining_fraction * 100;
            else if (scalar(bucket.remaining_count, 1e9) && Number.isSafeInteger(bucket.remaining_count))
                item.count = bucket.remaining_count;
            else
                continue;
            limits.push(item);
        }
    }
    return limits.sort((a, b) => Number(b.group.startsWith("Gemini")) - Number(a.group.startsWith("Gemini")) || Number(b.period === "five") - Number(a.period === "five"));
}
export async function readAcpUsage(who, ready, statusOnly = false) {
    const report = (status, limits = []) => ({ status, limits, at: Date.now() });
    if (!await ready())
        return report("disabled");
    const file = await acpPath(who);
    if (!file)
        return report("missing");
    if (who === "muse") {
        if (museAcpDisabled() || !await ready())
            return report("disabled");
        // A compact tile reports local availability only. Quota requires opening Usage.
        if (statusOnly)
            return report("ready");
        const reading = await readMuse(file, AbortSignal.timeout(15_000));
        return await ready() && file === await acpPath(who) ? reading : report("disabled");
    }
    if (who === "opencode" && statusOnly)
        return report("ready");
    const status = await acpAccess(who);
    if (status !== "ready" || statusOnly || who === "opencode")
        return report(status);
    if (!await ready() || file !== await acpPath(who))
        return report("disabled");
    const args = who === "agy" ? ["usage", "--json"] : ["--no-auto-update", "usage", "--json"];
    try {
        let output = "";
        const code = await run({ client: file, args, signal: AbortSignal.timeout(22_000), ms: 20_000, out: s => (output += s).length <= 256_000 });
        if (code === 0 && await ready())
            return report(status, parseAcpUsage(who, JSON.parse(output)));
    }
    catch { /* No diagnostic, CLI output or unknown amount becomes a quota. */ }
    return report(status);
}
