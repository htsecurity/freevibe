/**
 * Shape checks of S7's settings answers (web spec §2.6): roles and strategy, the plan card, the IA local
 * state and the catalog update outcome. The page reads only what it checked, so a wrong answer renders
 * nothing rather than garbage. Pure.
 */
import { checks } from "../envelope.js";
import { isRecord, localizedOf, num, str } from "../project/wire-check.js";
export const ROLES = ["architect", "coder", "advisor", "worker", "reviewer"];
export const STRATEGIES = ["balanced", "free-first", "best-quality"];
const isRole = (value) => typeof value === "string" && ROLES.includes(value);
const isStrategy = (value) => typeof value === "string" && STRATEGIES.includes(value);
function roleOf(value) {
    if (!isRecord(value) || !isRole(value.role) || typeof value.manual !== "boolean")
        return undefined;
    const model = str(value.model);
    const inPer1M = num(value.inPer1M);
    const outPer1M = num(value.outPer1M);
    return {
        role: value.role, manual: value.manual,
        ...(model !== undefined ? { model } : {}),
        ...(typeof value.free === "boolean" ? { free: value.free } : {}),
        ...(inPer1M !== undefined && outPer1M !== undefined ? { inPer1M, outPer1M } : {}),
        ...(value.freeStart === true ? { freeStart: true } : {}),
    };
}
export function rolesOf(data) {
    if (!isRecord(data) || !Array.isArray(data.roles) || !isStrategy(data.strategy))
        return undefined;
    return {
        roles: data.roles.flatMap((item) => roleOf(item) ?? []), strategy: data.strategy,
        ...(typeof data.autoAdvisor === "boolean" ? { autoAdvisor: data.autoAdvisor } : {}),
        ...(typeof data.autoSubtasks === "boolean" ? { autoSubtasks: data.autoSubtasks } : {}),
        ...(typeof data.modelTeam === "boolean" ? { modelTeam: data.modelTeam } : {}),
    };
}
export function applyOf(data) {
    if (isRecord(data) && data.status === "applied")
        return { status: "applied" };
    return checks.consent(data);
}
const PLAN_OUTCOMES = new Set(["pending", "applied", "not-applied", "unknown"]);
export function planOutcomeOf(data) {
    return isRecord(data) && typeof data.outcome === "string" && PLAN_OUTCOMES.has(data.outcome) ? data.outcome : undefined;
}
const EFFORTS = new Set(["low", "medium", "high", "max"]);
const SOURCES = new Set(["llm", "data", "fallback"]);
function planRoleOf(value) {
    if (!isRecord(value) || !isRole(value.role) || str(value.name) === undefined)
        return undefined;
    const price = str(value.price);
    const score = num(value.score);
    return {
        role: value.role, name: value.name,
        ...(price !== undefined ? { price } : {}),
        ...(typeof value.free === "boolean" ? { free: value.free } : {}),
        ...(score !== undefined ? { score } : {}),
    };
}
function newModelsOf(value) {
    if (!Array.isArray(value))
        return [];
    return value.flatMap((item) => (isRecord(item) && str(item.name) !== undefined ? [item.name] : []));
}
export function planOf(data) {
    if (!isRecord(data) || str(data.planId) === undefined || str(data.title) === undefined || str(data.summary) === undefined)
        return undefined;
    if (!SOURCES.has(String(data.source)) || !EFFORTS.has(String(data.effort)) || !Array.isArray(data.roles))
        return undefined;
    const totalUsd = num(data.totalUsd);
    const hours = num(data.hours);
    if (totalUsd === undefined || hours === undefined)
        return undefined;
    const budgetUsd = num(data.budgetUsd);
    return {
        planId: data.planId, source: data.source, title: data.title, summary: data.summary,
        roles: data.roles.flatMap((item) => planRoleOf(item) ?? []), effort: data.effort,
        totalUsd, hours, overBudget: data.overBudget === true, newModels: newModelsOf(data.newModels),
        ...(budgetUsd !== undefined ? { budgetUsd } : {}),
    };
}
function unusableOf(value) {
    if (!isRecord(value))
        return undefined;
    if (value.kind === "no-tools" || value.kind === "no-info")
        return { kind: value.kind };
    const sizeBytes = num(value.sizeBytes);
    const memoryBytes = num(value.memoryBytes);
    return value.kind === "too-big" && sizeBytes !== undefined && memoryBytes !== undefined ? { kind: "too-big", sizeBytes, memoryBytes } : undefined;
}
const LOCAL_SERVERS = new Set(["none", "custom", "ollama"]);
function localRowOf(value) {
    if (!isRecord(value) || str(value.id) === undefined)
        return undefined;
    const flags = [value.tools, value.fits, value.eligible, value.recommended];
    if (flags.some((flag) => typeof flag !== "boolean"))
        return undefined;
    const sizeBytes = num(value.sizeBytes);
    const contextLength = num(value.contextLength);
    const ref = str(value.ref);
    const unusable = unusableOf(value.unusable);
    return {
        id: value.id, tools: value.tools === true, fits: value.fits === true, eligible: value.eligible === true, recommended: value.recommended === true,
        ...(ref !== undefined ? { ref } : {}),
        ...(sizeBytes !== undefined ? { sizeBytes } : {}),
        ...(contextLength !== undefined ? { contextLength } : {}),
        ...(unusable !== undefined ? { unusable } : {}),
        ...(value.toolsUnknown === true ? { toolsUnknown: true } : {}),
    };
}
export function localOf(data) {
    if (!isRecord(data) || typeof data.running !== "boolean" || !Array.isArray(data.models))
        return undefined;
    const current = str(data.current);
    const numCtx = num(data.numCtx);
    const window = num(data.window);
    return {
        running: data.running, otherUser: data.otherUser === true, models: data.models.flatMap((item) => localRowOf(item) ?? []), thinking: data.thinking === true,
        ...(typeof data.servers === "string" && LOCAL_SERVERS.has(data.servers) ? { servers: data.servers } : {}),
        ...(current !== undefined ? { current } : {}),
        ...(numCtx !== undefined ? { numCtx } : {}),
        ...(window !== undefined ? { window } : {}),
    };
}
export function localUseOf(data) {
    if (!isRecord(data) || str(data.model) === undefined || (data.restart !== "now" && data.restart !== "after-turn"))
        return undefined;
    return { model: data.model, restart: data.restart };
}
export function catalogOf(data) {
    if (!isRecord(data))
        return undefined;
    const last = data.last;
    if (!isRecord(last))
        return {};
    if (last.ok === true && str(last.next) !== undefined) {
        const previous = str(last.previous);
        const active = str(last.active);
        return { last: { ok: true, next: last.next, ...(previous !== undefined ? { previous } : {}), ...(active !== undefined ? { active } : {}) } };
    }
    const reason = localizedOf(last.reason);
    return last.ok === false && reason !== undefined ? { last: { ok: false, reason } } : {};
}
/** `GET /projects/:pid/loops` (P34): the loop detector's kinds the page names. */
export const LOOP_KINDS = ["exact-repeat", "oscillation", "error-thrash", "no-progress", "text-repeat"];
const isLoopKind = (value) => typeof value === "string" && LOOP_KINDS.includes(value);
export function advisorAnswerOf(data) {
    if (!isRecord(data) || typeof data.model !== "string")
        return undefined;
    if (typeof data.advice === "string")
        return { model: data.model, advice: data.advice };
    if (typeof data.failure === "string")
        return { model: data.model, failure: data.failure };
    return undefined;
}
export function loopsOf(data) {
    if (!isRecord(data) || !Array.isArray(data.detectors))
        return undefined;
    return { detectors: data.detectors.filter(isLoopKind) };
}
