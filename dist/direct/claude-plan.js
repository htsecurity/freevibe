import { stripTerminal } from "../lib/sanitize.js";
import { reviewerPath } from "../guardian/reviewer.js";
import { run } from "./process.js";
// Parse only the subscription summary. The activity breakdown can contain paths, names and
// unrelated percentages. Never log, cache or return the raw report.
const months = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");
function resetAt(line, at, minutes) {
    const match = /\bresets?\s+(?:(?:on\s+)?([a-z]{3})\s+(\d{1,2})(?:,)?\s+)?(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*(?:\(([^()]+)\))?\s*$/iu.exec(line);
    if (!match)
        return;
    const [, mon, day, h, m, meridiem, zone] = match;
    // The tool uses the machine's time zone. Drop ambiguous times instead of guessing.
    if (zone && zone !== Intl.DateTimeFormat().resolvedOptions().timeZone)
        return;
    const hour = Number(h), minute = Number(m ?? 0);
    if (minute > 59 || (meridiem ? hour < 1 || hour > 12 : hour > 23))
        return;
    const hh = meridiem ? hour % 12 + (meridiem.toLowerCase() === "pm" ? 12 : 0) : hour;
    const date = new Date(at);
    if (mon) {
        const month = months.indexOf(mon.toLowerCase());
        if (month < 0)
            return;
        date.setMonth(month, Number(day));
        if (date.getMonth() !== month)
            return;
        if (month === 0 && new Date(at).getMonth() === 11)
            date.setFullYear(date.getFullYear() + 1);
    }
    date.setHours(hh, minute, 0, 0);
    if (!mon && date.getTime() <= at)
        date.setDate(date.getDate() + 1);
    const reset = date.getTime();
    if (date.getHours() === hh && reset > at && reset - at <= minutes * 60_000 + 3_600_000)
        return reset;
    return;
}
export function parseClaudePlan(output, at = Date.now()) {
    const result = {};
    const lines = stripTerminal(output).split(/\r?\n/u).slice(0, 14);
    for (const raw of lines) {
        const line = raw.trim();
        if (/^(?:what[’']s contributing|approximate|last (?:24h|7d)|top |usage credits|extra usage)/iu.test(line))
            break;
        const row = /^Current (session|week(?: \((all models|fable|opus|sonnet)(?: only)?\))?):\s*(\d{1,3}(?:\.\d+)?)%\s+(used|left|remaining)\b/iu.exec(line);
        if (!row)
            continue;
        const n = Number(row[3]);
        if (n > 100)
            continue;
        const used = row[4]?.toLowerCase() === "used" ? n : Math.round((100 - n) * 100) / 100;
        const session = row[1]?.toLowerCase() === "session";
        const minutes = session ? 300 : 10080;
        const reset = resetAt(line, at, minutes);
        const reading = { used, minutes, at, ...(reset ? { reset } : {}) };
        const model = row[2]?.toLowerCase();
        if (model === "fable" || model === "opus" || model === "sonnet")
            result[model] = reading;
        else if (session)
            result.session = reading;
        else
            result.week = reading;
    }
    return Object.keys(result).length ? { ...result, report: true } : undefined;
}
export async function readClaudePlan(signal) {
    const client = await reviewerPath("claude");
    if (!client || signal.aborted)
        return;
    let output = "";
    const code = await run({ client, signal, ms: 50_000,
        args: ["-p", "--no-session-persistence", "--safe-mode", "--tools", "", "--strict-mcp-config", "--", "/usage"],
        out: chunk => (output += chunk).length <= 65536 });
    return code === 0 ? parseClaudePlan(output) : undefined;
}
