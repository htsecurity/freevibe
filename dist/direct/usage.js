import { constants } from "node:fs";
import { mkdir, open, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { knownModelPrice, estimateCallCostUsd, pricedServedRef } from "../agent/orchestrator/pricing.js";
import { isAcpAgent } from "./acp-types.js";
import { freevibePaths } from "../lib/paths.js";
import { eventFileName, parseEventLine, utcDay } from "../usage/event-log.js";
import { saveClaude } from "./claude-limits.js";
import { record } from "./limits.js";
const day = 86_400_000;
const maxFile = 8 * 1_048_576;
const count = (n) => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
const price = (n) => typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= 1e6;
const filename = (ms) => "direct-" + eventFileName(ms);
function parse(v) {
    if (!record(v) || (v.who !== "codex" && v.who !== "claude" && !isAcpAgent(v.who)) || !count(v.t) || !count(v.input) || !count(v.output))
        return;
    const { who, t, input, output, cached, usd } = v;
    if (!count(input + output) || (cached !== undefined && (!count(cached) || cached > input)) || (usd !== undefined && !price(usd)))
        return;
    if (isAcpAgent(who)) {
        if (usd !== undefined || v.guardian !== undefined || cached !== undefined)
            return;
        if (v.unmetered === true && input === 0 && output === 0)
            return { who, t, input, output, unmetered: true };
    }
    if (v.unmetered !== undefined || v.guardian !== undefined && v.guardian !== true)
        return;
    return { who, t, input, output, cached, usd, ...(v.guardian ? { guardian: true } : {}) };
}
/** Direct usage is separate from the gateway ledger. Store counts only, never raw messages or model streams. */
export async function recordTurn(who, answer, dir = freevibePaths().usageDir, now = Date.now()) {
    if (who === "claude" && answer.balances)
        await saveClaude(answer.balances, dir, now).catch(() => undefined);
    const event = answer.stats && parse({ ...answer.stats, who, t: now, guardian: answer.guardian });
    if (event)
        await appendDirect(event, dir, now);
}
/** Native ACP tasks are distinct from Google and xAI requests via the API gateway.
 * Missing token counts and the price of an included subscription remain unknown. */
export async function recordClient(who, usage, dir = freevibePaths().usageDir, now = Date.now()) {
    const event = usage && parse({ who, t: now, input: usage.prompt, output: usage.completion });
    await appendDirect(event ?? { who, t: now, unmetered: true, input: 0, output: 0 }, dir, now);
}
async function appendDirect(event, dir, now) {
    try {
        await mkdir(dir, { recursive: true, mode: 0o700 });
        const file = await open(join(dir, filename(now)), constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600);
        try {
            const info = await file.stat();
            if (info.isFile() && info.size < maxFile)
                await file.write(JSON.stringify(event) + "\n");
        }
        finally {
            await file.close();
        }
        const floor = filename(now - 30 * day);
        for (const name of await readdir(dir))
            if (/^direct-\d{4}-\d\d-\d\d\.jsonl$/u.test(name) && name < floor)
                await rm(join(dir, name), { force: true });
    }
    catch { /* A missing counter must never turn a valid answer into a failed request. */ }
}
function fromGateway(line) {
    const e = parseEventLine(line);
    if (!e || (e.k !== "req" && e.k !== "tok") || (e.pt === undefined && e.ct === undefined))
        return;
    const input = e.pt ?? 0, output = e.ct ?? 0;
    if (!count(input + output))
        return;
    const ref = pricedServedRef(e.p, e.k === "tok" ? e.served ?? e.m : e.m, e.m);
    const incomplete = e.pt === undefined || e.ct === undefined;
    const usd = !incomplete && knownModelPrice(ref) ? estimateCallCostUsd(ref, input, output) : undefined;
    return { who: "gateway", t: e.t, input, output, usd: price(usd) ? usd : undefined, incomplete };
}
export function startActivity(days, now) {
    const series = () => Array.from({ length: days === 1 ? 24 : days }, () => 0);
    const empty = () => ({ input: 0, output: 0, cached: 0, usd: 0, reports: 0, priced: 0, tokens: series(), cost: series() });
    return { now, days, partial: false, data: { codex: empty(), claude: empty(), agy: empty(), grok: empty(), opencode: empty(), muse: empty(), gateway: empty() } };
}
export function addReport(a, event) {
    const start = a.now - a.days * day;
    if (!count(event.t) || event.t < start || event.t > a.now)
        return;
    const t = a.data[event.who];
    if (event.unmetered) {
        t.unmetered = (t.unmetered ?? 0) + 1;
        return;
    }
    const i = Math.min(t.tokens.length - 1, Math.floor((event.t - start) / (a.days === 1 ? 3_600_000 : day)));
    if (!count(event.input + event.output + t.input + t.output)) {
        a.partial = true;
        return;
    }
    if (event.incomplete)
        a.partial = true;
    t.reports++;
    t.input += event.input;
    t.output += event.output;
    t.cached += event.cached ?? 0;
    t.tokens[i] = (t.tokens[i] ?? 0) + event.input + event.output;
    if (event.guardian && event.who !== "gateway") {
        const review = t.guardian ??= { reports: 0, tokens: 0, priced: 0, usd: 0 };
        review.reports++;
        review.tokens += event.input + event.output;
        if (price(event.usd)) {
            review.priced++;
            review.usd += event.usd;
        }
    }
    if (price(event.usd)) {
        t.priced++;
        t.usd += event.usd;
        t.cost[i] = (t.cost[i] ?? 0) + event.usd;
    }
}
/** Rolling 24h / 7d / 30d. Stream day files in order, never return individual records or model names. */
export async function activity(days, dir = freevibePaths().usageDir, now = Date.now()) {
    const a = startActivity(days, now);
    const names = new Set(await readdir(dir).catch(() => []));
    let lines = 0;
    for (let d = 0; d <= days; d++) {
        const date = now - d * day;
        for (const name of [filename(date), eventFileName(date)]) {
            if (!names.has(name))
                continue;
            try {
                const file = await open(join(dir, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
                try {
                    const info = await file.stat();
                    if (!info.isFile() || info.size > maxFile) {
                        a.partial = true;
                        continue;
                    }
                    for await (const line of file.readLines({ autoClose: false })) {
                        if (++lines > 180_000) {
                            a.partial = true;
                            return a;
                        }
                        if (line.length > 1024) {
                            a.partial = true;
                            continue;
                        }
                        if (name === utcDay(date) + ".jsonl") {
                            const entry = fromGateway(line);
                            if (entry)
                                addReport(a, entry);
                        }
                        else {
                            try {
                                const entry = parse(JSON.parse(line));
                                if (entry)
                                    addReport(a, entry);
                                else
                                    a.partial = true;
                            }
                            catch {
                                a.partial = true;
                            }
                        }
                    }
                }
                finally {
                    await file.close();
                }
            }
            catch {
                a.partial = true;
            }
        }
    }
    return a;
}
