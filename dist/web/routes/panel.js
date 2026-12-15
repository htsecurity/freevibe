import { z } from "zod";
import { weeklyOf } from "../../direct/turn-meter.js";
import { readClaudePlan } from "../../direct/claude-plan.js";
import { acpAgents, acpValue } from "../../direct/acp-types.js";
import { acpLogin } from "../../direct/acp-client.js";
import { readAcpUsage } from "../../direct/acp-usage.js";
import { account } from "../../direct/client.js";
import { bridgeCommand, readClaude } from "../../direct/claude-limits.js";
import { readCodexLimits } from "../../direct/codex-limits.js";
import { activity } from "../../direct/usage.js";
import { reviewerPath } from "../../guardian/reviewer.js";
import { PlaneError, requireValid, sendOk } from "../pipeline.js";
const input = z.discriminatedUnion("action", [
    z.strictObject({ action: z.literal("weekly"), who: z.enum(["codex", "claude", ...acpAgents]), model: z.string().regex(acpValue).optional(), manual: z.literal(true).optional() }),
    z.strictObject({ action: z.literal("limits") }),
    z.strictObject({ action: z.literal("client"), who: z.enum(acpAgents), statusOnly: z.boolean() }),
    z.strictObject({ action: z.literal("signin"), who: z.enum(acpAgents), confirm: z.literal(true) }),
    z.strictObject({ action: z.literal("claude-report") }),
    z.strictObject({ action: z.literal("activity"), days: z.union([z.literal(1), z.literal(7), z.literal(30)]) }),
    z.strictObject({ action: z.literal("bridge") }),
]);
const readings = new WeakMap();
function memo(s) {
    let state = readings.get(s);
    if (!state) {
        state = { reports: new Map() };
        readings.set(s, state);
    }
    return state;
}
function closed() {
    return new PlaneError(403, "forbidden", { es: "Vuelve a abrir la aplicación local para ver tus datos.", en: "Open the local app again to see your data." });
}
async function limits(s, m) {
    const off = { accounts: { codex: "disabled", claude: "disabled" }, limits: { codex: {}, claude: {} }, at: Date.now() };
    if (!(await s.features()).webShell) {
        delete m.last;
        return off;
    }
    if (!m.loading)
        m.loading = (async () => {
            const [claude, codex] = await Promise.all([account("claude"), account("codex")]);
            const report = claude === "ready" ? readClaude().catch(() => ({})) : Promise.resolve({});
            let values = {};
            if (codex === "ready" && (await s.features()).webShell) {
                if (m.last && m.last.until > Date.now())
                    values = m.last.balances;
                else {
                    values = await readCodexLimits(AbortSignal.timeout(22_000)).catch(() => undefined) ?? {};
                    const until = Math.min(Date.now() + 90_000, ...Object.values(values).map(v => v.reset ?? Infinity));
                    if (Object.keys(values).length)
                        m.last = { until, balances: values };
                    else
                        delete m.last;
                }
            }
            else
                delete m.last;
            if (!(await s.features()).webShell)
                return off;
            const local = await report;
            if (!(await s.features()).webShell)
                return off;
            return { accounts: { codex, claude }, limits: { codex: values, claude: local }, at: Date.now() };
        })().finally(() => { delete m.loading; });
    return m.loading;
}
async function panel({ services: s, session, res, body }) {
    const request = requireValid(input, body);
    const live = () => !!session && s.auth.hasLiveSession(session.key) && !res.destroyed;
    if (!live())
        throw closed();
    // A chat must never inherit the dashboard's example, an old report from disk, or
    // a result issued to a different account. Only consult the selected official client.
    if (request.action === "weekly") {
        const allowed = async () => live() && (await s.features()).webShell;
        const none = () => sendOk(res, {});
        const { who } = request;
        if (who === "opencode" || !await allowed())
            return none();
        const cancel = new AbortController();
        const abort = () => cancel.abort();
        res.once("close", abort);
        try {
            const signal = AbortSignal.any([cancel.signal, AbortSignal.timeout(who === "claude" ? 52_000 : 18_000)]);
            const read = async () => {
                if (who === "codex")
                    return (await readCodexLimits(signal))?.week;
                if (who === "claude") {
                    // Never run print mode on a timer. An explicit /usage request is a separate action.
                    if (!request.manual || await account(who, undefined, signal) !== "ready" || !await allowed())
                        return;
                    return (await readClaudePlan(signal))?.week;
                }
                return weeklyOf(who, await readAcpUsage(who, allowed), request.model);
            };
            const week = await read().catch(() => undefined);
            if (!live())
                return;
            if (!week || week.minutes !== 10080 || week.reset !== undefined && week.reset <= Date.now() || signal.aborted || !await allowed())
                return none();
            if ((who === "claude" || who === "codex") && await account(who, undefined, signal) !== "ready")
                return none();
            if (live())
                sendOk(res, await allowed() ? { week } : {});
            return;
        }
        finally {
            res.off("close", abort);
        }
    }
    const state = memo(s);
    if (request.action === "client" || request.action === "signin") {
        const allowed = async () => live() && (await s.features()).webShell;
        const who = request.who;
        const clients = state.clients ??= new Map();
        if (request.action === "signin") {
            if (!await allowed())
                throw closed();
            const status = await acpLogin(who);
            if (!await allowed())
                throw closed();
            sendOk(res, { status, limits: [], at: Date.now() });
            return;
        }
        const result = request.statusOnly ? readAcpUsage(who, allowed, true) :
            clients.get(who) ?? readAcpUsage(who, allowed).finally(() => clients.delete(who));
        if (!request.statusOnly)
            clients.set(who, result);
        const value = await result;
        if (!live())
            throw closed();
        sendOk(res, (await s.features()).webShell ? value : { status: "disabled", limits: [], at: Date.now() });
        return;
    }
    if (request.action === "claude-report") {
        // Claude sometimes builds several weeks of activity before printing its summary.
        // Keep that work separate so Codex and any local reading appear immediately.
        if (!(await s.features()).webShell || !live() || await account("claude") !== "ready")
            throw closed();
        state.report ??= readClaude(undefined, Date.now(), AbortSignal.timeout(52_000)).finally(() => { delete state.report; });
        const claude = await state.report;
        if (!live() || !(await s.features()).webShell || await account("claude") !== "ready")
            throw closed();
        sendOk(res, claude);
        return;
    }
    if (request.action === "activity") {
        const days = request.days;
        const cached = state.reports.get(days);
        const value = cached && cached.until > Date.now() ? cached.value : activity(days);
        if (value !== cached?.value)
            state.reports.set(days, { until: Date.now() + 3_000, value });
        const result = await value;
        if (!live())
            throw closed();
        sendOk(res, result);
        return;
    }
    if (request.action === "bridge") {
        if (!(await s.features()).webShell || !live() || await account("claude") !== "ready")
            throw closed();
        const client = await reviewerPath("claude");
        const command = client ? bridgeCommand(client) : undefined;
        if (!live() || !(await s.features()).webShell)
            throw closed();
        sendOk(res, { command: command ?? null });
        return;
    }
    const value = await limits(s, state);
    if (!live())
        throw closed();
    sendOk(res, value);
}
export const PANEL_ROUTES = [
    { method: "POST", path: "/app/api/panel", access: "session", bodyLimit: 300, handle: panel },
];
