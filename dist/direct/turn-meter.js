import { estimateTokens } from "../agent/context.js";
import { record } from "./limits.js";
const count = (n) => Number.isSafeInteger(n) && Number(n) >= 0 && Number(n) <= 1_000_000_000;
const percentage = (n) => typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= 100;
function windowReading(used, size) {
    if (!count(used) || !count(size) || !size || used > size)
        return;
    return { source: "window", tokens: used, limit: size };
}
export function packetEstimate(chars) {
    return count(chars) && chars > 0 ? { source: "estimate", tokens: estimateTokens(chars) } : undefined;
}
/** Only the current message. total_input_tokens and result.usage are cumulative. */
function claudeInput(v) {
    if (!record(v) || !count(v.input_tokens))
        return;
    const read = v.cache_read_input_tokens ?? 0, write = v.cache_creation_input_tokens ?? 0;
    if (!count(read) || !count(write))
        return;
    const total = v.input_tokens + read + write;
    return count(total) ? total : undefined;
}
export function claudeWindow(row, prior) {
    if (row.parent_tool_use_id != null || row.agent_id != null)
        return;
    const ctx = row.context_window;
    if (record(ctx)) {
        const tokens = claudeInput(ctx.current_usage);
        const limit = ctx.context_window_size;
        if (percentage(ctx.used_percentage))
            return { source: "window", percent: ctx.used_percentage,
                ...(count(limit) && limit ? { limit, ...(tokens !== undefined && tokens <= limit ? { tokens } : {}) } : {}) };
        return windowReading(tokens, limit);
    }
    const msg = row.type === "assistant" ? row.message : row.type === "stream_event" && record(row.event) && row.event.type === "message_start" ? row.event.message : undefined;
    const input = record(msg) ? claudeInput(msg.usage) : undefined;
    if (input !== undefined)
        return { source: "input", tokens: input };
    // Bind the capacity only when the same invocation unambiguously reports one model.
    if (row.type === "result" && row.subtype === "success" && prior?.source === "input" && record(row.modelUsage)) {
        const models = Object.values(row.modelUsage);
        if (models.length === 1 && record(models[0])) {
            const reading = windowReading(prior.tokens, models[0].contextWindow);
            if (reading)
                return { ...reading, source: "input" };
        }
    }
    return;
}
export function acpWindow(update) {
    if (update.sessionUpdate === "usage_update")
        return windowReading(update.used, update.size);
    return;
}
/** A Codex exec completion reports the whole turn. Only use the latest request if explicitly identified. */
export function codexWindow(row, thread) {
    if (!thread || row.method !== "thread/tokenUsage/updated" || !record(row.params) || row.params.threadId !== thread)
        return;
    const u = row.params.tokenUsage;
    if (!record(u) || !record(u.last))
        return;
    return windowReading(u.last.totalTokens, u.modelContextWindow);
}
export function weeklyOf(who, report, model) {
    if (report.status !== "ready" || who === "opencode")
        return;
    const family = who === "agy" ? model?.match(/gemini|claude|gpt/iu)?.[0]?.toLowerCase() : undefined;
    const matches = report.limits.filter(q => q.period === "week" && (who !== "agy" || !!family && q.group.toLowerCase().split(" + ").includes(family)));
    const item = matches[0];
    if (matches.length !== 1 || !item || !percentage(item.left))
        return;
    return { used: Math.round((100 - item.left) * 100) / 100, minutes: 10080, at: report.at, ...(item.reset ? { reset: item.reset } : {}) };
}
