import { claudeWindow, codexWindow } from "./turn-meter.js";
import { stripTerminal } from "../lib/sanitize.js";
import { claudeEvent, newer } from "./limits.js";
function object(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value) ? value : undefined;
}
function json(value) {
    try {
        return object(JSON.parse(value));
    }
    catch {
        return undefined;
    }
}
/** Only answer the authentication-method question. Never pass the status text or profile to the UI. */
export function accessFrom(who, code, out, err) {
    if (code === null)
        return "unknown";
    if (who === "codex") {
        const lines = stripTerminal([out, err].join("\n")).split(/\r?\n/u).map(s => s.trim()).filter(Boolean);
        if (lines.some(s => /\b(?:api[ -]?key|access token|workload identity|service account)\b/iu.test(s)))
            return "api";
        if (lines.length !== 1)
            return "unknown";
        if (code === 0 && /^Logged in (?:using|with) ChatGPT\.?$/iu.test(lines[0] ?? ""))
            return "ready";
        return /^Not logged in\.?$/iu.test(lines[0] ?? "") ? "signed-out" : "unknown";
    }
    const auth = json(out);
    if (!auth)
        return "unknown";
    const method = auth.authMethod;
    if ((auth.apiKeySource && auth.apiKeySource !== "none") ||
        (auth.apiProvider && auth.apiProvider !== "firstParty") ||
        (typeof method === "string" && /api.?key|console|bedrock|vertex|foundry/iu.test(method)))
        return "api";
    if (auth.loggedIn === false && method === "none")
        return "signed-out";
    if (code === 0 && auth.loggedIn === true && auth.apiProvider === "firstParty" &&
        (method === "claude.ai" || method === "claudeAi"))
        return "ready";
    return "unknown";
}
const numberOf = (n) => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
function tokens(v, who, usd) {
    const d = object(v);
    if (!numberOf(d?.input_tokens) || !numberOf(d?.output_tokens))
        return;
    const cached = who === "codex" ? d.cached_input_tokens : d.cache_read_input_tokens;
    // Codex includes cached input in its input count. Claude reports reads and writes separately.
    const reads = numberOf(cached) ? cached : 0;
    const writes = numberOf(d.cache_creation_input_tokens) ? d.cache_creation_input_tokens : 0;
    const input = d.input_tokens + (who === "claude" ? reads + writes : 0);
    if (!numberOf(input) || reads > input || !numberOf(input + d.output_tokens))
        return;
    return { input, output: d.output_tokens, ...(numberOf(cached) ? { cached } : {}),
        ...(who === "claude" && typeof usd === "number" && Number.isFinite(usd) && usd >= 0 && usd <= 1_000_000 ? { usd } : {}) };
}
/** Collect the final answer and usage. Native adapters may also report
 * complete public top-level commentary and bounded tool events. Never
 * forward raw streams, reasoning, partial messages or tool I/O as prose. */
export function answers(who, progress, native = false, work, say) {
    let text = "";
    let done = false;
    let failed = false;
    let stats;
    let last, thread;
    let balances;
    let count = 0;
    let pending = "";
    let beforeAction = "";
    let total = 0;
    function line(s) {
        if (!s.trim())
            return;
        const entry = json(s);
        if (!entry) {
            failed = true;
            return;
        }
        if (who === "codex" && entry.type === "thread.started" && typeof entry.thread_id === "string" && entry.thread_id.length <= 128)
            thread ??= entry.thread_id;
        if (who === "codex" && thread && typeof entry.thread_id === "string" && entry.thread_id !== thread)
            return;
        if (native && who === "codex" && entry.parent_tool_use_id != null)
            return;
        if (work) {
            const context = who === "claude" ? claudeWindow(entry, last) : codexWindow(entry, thread);
            if (context) {
                last = context;
                work({ type: "meter", context });
            }
        }
        // Some releases don't tag commentary. A completed, public agent
        // message followed by an actual operation is an interim update. A lone
        // one is the final answer and must never be shown twice.
        if (native && who === "codex" && (entry.type === "item.started" || entry.type === "item.completed")
            && ["command_execution", "file_change", "web_search", "mcp_tool_call", "collab_tool_call"].includes(String(object(entry.item)?.type))) {
            if (beforeAction) {
                say?.(beforeAction);
                beforeAction = "";
                text = "";
            }
        }
        if (entry.type === "system" || entry.type === "item.started" || entry.type === "item.completed")
            work?.(entry);
        // Only completed public messages from the main CLI. Never stream raw
        // deltas, child prompts, thinking, debug events or tool I/O to the chat.
        if (native && entry.parent_tool_use_id == null && entry.isSynthetic !== true) {
            if (who === "codex" && entry.type === "item.completed") {
                const message = object(entry.item);
                if (message?.type === "agent_message" && typeof message.text === "string") {
                    beforeAction = message.phase == null && message.text.length <= 2400 ? message.text : "";
                    if (message.phase === "commentary")
                        say?.(message.text);
                }
            }
            if (who === "claude" && (entry.type === "assistant" || entry.type === "user")) {
                const content = object(entry.message)?.content;
                if (Array.isArray(content)) {
                    const blocks = content.slice(0, 128).map(object);
                    if (entry.type === "assistant") {
                        const prose = blocks.flatMap(block => block?.type === "text" && typeof block.text === "string" ? [block.text] : []).join("\n");
                        if (blocks.some(block => block?.type === "tool_use")) {
                            const lead = prose || beforeAction;
                            if (lead)
                                say?.(lead);
                            beforeAction = "";
                        }
                        else if (prose)
                            beforeAction = prose.length <= 2400 ? prose : "";
                    }
                    else if (blocks.some(block => block?.type === "tool_result"))
                        beforeAction = "";
                    for (const block of blocks) {
                        if (entry.type === "assistant" && block?.type === "tool_use" && typeof block.id === "string" && typeof block.name === "string") {
                            // Do not infer launched subagents from a request to start one.
                            // Their actual lifecycle is reported by the system events below.
                            if (/^(?:Agent|Task|Workflow|Advisor)$/iu.test(block.name))
                                continue;
                            const input = object(block.input);
                            work?.({ type: "claude-tool", id: block.id, state: "running", name: block.name,
                                file: input?.file_path ?? input?.path, command: input?.command });
                        }
                        if (entry.type === "user" && block?.type === "tool_result" && typeof block.tool_use_id === "string") {
                            work?.({ type: "claude-tool", id: block.tool_use_id, state: block.is_error === true ? "error" : "done" });
                        }
                    }
                }
            }
        }
        // Only the two public server-tool envelope fields may enter the advisor progress channel.
        if (who === "claude" && work && entry.type === "assistant") {
            const blocks = object(entry.message)?.content;
            if (Array.isArray(blocks))
                for (const raw of blocks.slice(0, 128)) {
                    const block = object(raw);
                    if (block?.type === "server_tool_use" && block.name === "advisor" && typeof block.id === "string")
                        work({ type: "advisor-block", id: block.id, state: "running" });
                    if (block?.type === "advisor_tool_result" && typeof block.tool_use_id === "string") {
                        const kind = object(block.content)?.type;
                        const state = kind === "advisor_result" || kind === "advisor_redacted_result" ? "done" : kind === "advisor_tool_result_error" ? "error" : "unconfirmed";
                        work({ type: "advisor-block", id: block.tool_use_id, state });
                    }
                }
        }
        if (who === "codex") {
            const item = object(entry.item);
            if (entry.type === "item.completed" && item?.type === "agent_message" && entry.isSynthetic !== true && (item.phase == null || item.phase === "final_answer") && typeof item.text === "string") {
                if (item.text)
                    work?.({ type: "message" });
                text = item.text;
                progress(text.length);
            }
            if (entry.type === "turn.failed" || entry.type === "error")
                failed = true;
            if (entry.type === "turn.completed") {
                done = true;
                stats = tokens(entry.usage, who);
            }
            if (!native && typeof item?.type === "string" && ["command_execution", "file_change", "mcp_tool_call", "web_search"].includes(item.type))
                failed = true;
        }
        else {
            const update = claudeEvent(entry);
            if (update?.week && entry.parent_tool_use_id == null)
                work?.({ type: "meter", week: update.week });
            if (update)
                balances = newer(balances, update);
            const ev = object(entry.event);
            const delta = object(ev?.delta);
            if (entry.type === "stream_event" && ev?.type === "content_block_delta" && delta?.type === "text_delta" && typeof delta.text === "string") {
                if (delta.text)
                    work?.({ type: "message" });
                count += delta.text.length;
                progress(Math.min(count, 64_000));
            }
            if (entry.type === "result" && entry.parent_tool_use_id == null && entry.isSynthetic !== true) {
                if (entry.subtype !== "success" || entry.is_error === true || typeof entry.result !== "string") {
                    failed = true;
                    return;
                }
                text = entry.result;
                stats = tokens(entry.usage, who, entry.total_cost_usd);
                done = true;
            }
        }
    }
    return {
        add(chunk) {
            total += chunk.length;
            if (total > (native ? 24_000_000 : 1_500_000))
                return false;
            pending += chunk;
            let nl = pending.indexOf("\n");
            while (nl !== -1) {
                line(pending.slice(0, nl));
                pending = pending.slice(nl + 1);
                nl = pending.indexOf("\n");
            }
            return pending.length <= (native ? 3_000_000 : 640_000) && text.length <= 64_000;
        },
        finish() {
            if (pending)
                line(pending);
            if (failed || !done || !text.trim() || text.length > 64_000)
                return;
            return { text: stripTerminal(text).trim(), ...(stats ? { stats } : {}), ...(balances ? { balances } : {}) };
        },
    };
}
