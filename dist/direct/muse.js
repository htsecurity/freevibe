import { record } from "./limits.js";
import { run } from "./process.js";
/** Respect local opt-outs as well as gates enforced by the official client itself. */
export function museAcpDisabled(env = process.env) {
    const flag = env.MUSE_EXPERIMENTAL_ACP;
    return flag !== undefined && !/^(?:on|true|1)$/iu.test(flag)
        || /^(?:off|false|0)$/iu.test(env.MUSE_EXPERIMENTAL_SDK_ENABLED ?? "");
}
const ms = (value) => typeof value === "number" && Number.isSafeInteger(value) && value >= 946684800000 && value < 4102444800000;
/** "muse usage --json" v1, with no fallback to inference, transcripts or account files.
 * A saved key takes precedence in the client. Never present that as a subscription. */
export function museReading(raw, now = Date.now()) {
    const unknown = { status: "unknown", limits: [], at: now };
    if (!record(raw) || raw.schemaVersion !== 1)
        return unknown;
    if (raw.reason === "api_key")
        return { ...unknown, status: "api" };
    if (raw.reason === "not_logged_in")
        return { ...unknown, status: "signed-out" };
    if (raw.reason === "no_allowance" || raw.reason === "server_sent_no_usage")
        return { ...unknown, issue: raw.reason };
    if (raw.reason != null || !record(raw.allowance))
        return unknown;
    const { allowance } = raw;
    if (allowance.asOfMs != null && !ms(allowance.asOfMs))
        return unknown;
    const at = ms(allowance.asOfMs) ? Math.min(allowance.asOfMs, now) : now;
    const limits = [];
    for (const [key, period, minutes] of [["window", "five", 300], ["weekly", "week", 10080]]) {
        const bucket = allowance[key];
        if (!record(bucket) || typeof bucket.usedPercent !== "number" || !Number.isFinite(bucket.usedPercent)
            || bucket.usedPercent < 0 || bucket.usedPercent > 100)
            continue;
        if (bucket.windowDurationMins != null && bucket.windowDurationMins !== minutes)
            continue;
        if (bucket.resetsAtMs != null && !ms(bucket.resetsAtMs))
            continue;
        limits.push({ group: "Muse", period, left: 100 - bucket.usedPercent,
            ...(ms(bucket.resetsAtMs) ? { reset: bucket.resetsAtMs } : {}) });
    }
    return limits.length ? { status: "ready", limits, at } : unknown;
}
export async function readMuse(file, signal, project) {
    const unknown = () => ({ status: "unknown", limits: [], at: Date.now() });
    try {
        let output = "", diagnostic = "";
        const code = await run({ client: file, args: ["usage", "--json"], project, signal, ms: 14_000,
            out: chunk => (output += chunk).length <= 64_000,
            err: chunk => (diagnostic += chunk).length <= 8_192 });
        if (code === null || signal.aborted)
            return unknown();
        if (code !== 0) {
            if (/\bnot logged in\b.*\bmuse login\b/iu.test(diagnostic))
                return { ...unknown(), status: "signed-out" };
            return unknown();
        }
        return museReading(JSON.parse(output));
    }
    catch {
        return unknown();
    }
}
