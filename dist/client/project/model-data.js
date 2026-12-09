import { isRecord } from "./wire-check.js";
const str = (value) => typeof value === "string";
const num = (value) => typeof value === "number" && Number.isFinite(value);
const bool = (value) => typeof value === "boolean";
function rowOf(value) {
    if (!isRecord(value) || !str(value.ref) || !str(value.name) || !str(value.provider) || !bool(value.free) || !num(value.inPer1M) || !num(value.outPer1M))
        return undefined;
    if (value.group !== "free" && value.group !== "cheap" && value.group !== "premium")
        return undefined;
    return value;
}
function rowsOf(value) {
    return Array.isArray(value) ? value.flatMap((item) => rowOf(item) ?? []) : [];
}
function routesOf(value) {
    if (!Array.isArray(value))
        return [];
    return value.flatMap((item) => (isRecord(item) && str(item.ref) && bool(item.enabled) ? [item] : []));
}
export function modelListOf(data) {
    if (!isRecord(data) || !num(data.total))
        return undefined;
    const recommended = Array.isArray(data.recommended)
        ? data.recommended.flatMap((item) => {
            const model = isRecord(item) ? rowOf(item.model) : undefined;
            return model ? [{ group: model.group, model }] : [];
        })
        : [];
    return {
        recommended, routes: routesOf(data.routes), models: rowsOf(data.models), connectOffers: rowsOf(data.connectOffers), total: data.total,
        ...(str(data.current) ? { current: data.current } : {}),
    };
}
export function actionOf(data) {
    if (!isRecord(data))
        return undefined;
    if (data.status === "applied")
        return { status: "applied" };
    if (data.status === "awaiting-consent" && str(data.promptId))
        return { status: "awaiting-consent", promptId: data.promptId };
    if (data.status === "needs-key" && str(data.provider))
        return { status: "needs-key", provider: data.provider };
    return undefined;
}
export function spendingOf(data) {
    if (!isRecord(data) || !num(data.spentUsd) || !isRecord(data.stats))
        return undefined;
    const stats = data.stats;
    const tokens = (num(stats.totalPromptTokens) ? stats.totalPromptTokens : 0) + (num(stats.totalCompletionTokens) ? stats.totalCompletionTokens : 0);
    return {
        spentUsd: data.spentUsd, ...(num(data.budgetUsd) ? { budgetUsd: data.budgetUsd } : {}), ...(str(data.goal) ? { goal: data.goal } : {}),
        requests: num(stats.totalRequests) ? stats.totalRequests : 0, tokens, savingsUsd: num(stats.estimatedSavingsUsd) ? stats.estimatedSavingsUsd : 0,
    };
}
