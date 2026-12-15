import { packetEstimate } from "./turn-meter.js";
import { localBalances, record } from "./limits.js";
const count = (n) => Number.isSafeInteger(n) && typeof n === "number" && n >= 0 && n <= 1e9;
const toolKind = (name) => {
    if (/^(?:write_file|edit_file|multi_edit|multi_edit_file|write|edit|delete|move|file_change|apply_patch|create_file|replace_file_content|write_to_file)$/iu.test(name))
        return "write";
    if (/^(?:read_file|list_files|read|glob|list_directory|view_file|list_dir|open_file|readfile|list_files_in_directory|cat)$/iu.test(name))
        return "read";
    if (/^(?:grep|search|search_content|web_search|web_fetch|grep_search|fetch|find_by_name|search_files|codebase_search)$/iu.test(name))
        return "search";
    if (/^(?:run_command|exec_command|command_execution|bash|execute|shell|run_shell_command|shell_command|terminal|run_terminal_command|execute_command|run|command)$/iu.test(name))
        return "command";
    if (/^(?:check|validate|run_tests|test)$/iu.test(name))
        return "check";
    if (/^mcp/iu.test(name))
        return "connect";
    if (/^(?:ask_advisor|advisor)$/iu.test(name))
        return "advisor";
    return "tool";
};
// Do not display a shell line, arguments, URLs or provider-provided tool titles.
// A tiny list of familiar, unambiguous command prefixes is enough to identify a check.
function commandHint(value) {
    if (typeof value !== "string" || value.length > 8192)
        return;
    // Codex exec commonly reports e.g. /bin/zsh -lc 'npm test'. Inspect only
    // a fixed shell prefix; never execute or render the original command.
    const line = value.trim().replace(/^(?:\/(?:usr\/)?bin\/)?(?:zsh|bash|sh) -(?:lc|c)\s+["']?/u, "").replace(/["']$/u, "").replace(/\s+/gu, " ");
    if (/^(?:rg|grep|find|fd)(?=\s|$)/u.test(line))
        return { kind: "search", title: undefined };
    if (/^(?:cat|head|tail|ls|sed -n)(?=\s|$)/u.test(line)) {
        // Only a single plain file argument can be displayed. Never expose a
        // shell expression, a flag, a URL, a directory or a second argument.
        const file = /^(?:cat|head|tail) (?:-- )?((?:[\p{L}\d_.-]+\/)*[\p{L}\d][\p{L}\d_.-]{0,62})$/u.exec(line)?.[1];
        return { kind: "read", title: undefined, file };
    }
    const check = /^(?:(?:npm|yarn|pnpm|bun)(?: run)? (?:test|check|lint|typecheck)|(?:npx |pnpm exec )?(?:vitest|jest|tsc|playwright test)|node --(?:check|test)|(?:python3? -m )?(?:pytest|unittest)|go test|cargo test|swift test)(?=\s|$)/u.exec(line)?.[0];
    const cmd = /^(?:git (?:status|diff|log)|(?:npm|pnpm|yarn|bun)(?: run)? build|npm|pnpm|node|python3?|swift|go|cargo|bun|yarn|git)(?=\s|$)/u.exec(line)?.[0];
    if (check)
        return { kind: "check", title: check };
    if (cmd)
        return { kind: "command", title: cmd };
}
// Some clients label every call "other" and send the tool name separately.
// Only match known, literal names. No untrusted title is returned or persisted.
function acpKind(row, input) {
    const fallback = record(row._meta) ? row._meta : {};
    for (const candidate of [row.kind, row.name, row.toolName, fallback.toolName, input.tool_name, row.title]) {
        if (typeof candidate !== "string" || candidate.length > 320)
            continue;
        const prefix = /^([a-z][a-z0-9_-]{0,40})(?=$|[\s(:])/iu.exec(candidate.trim())?.[1];
        if (!prefix)
            continue;
        const kind = toolKind(prefix);
        if (kind !== "tool")
            return kind;
    }
    if (typeof input.command === "string" || typeof input.CommandLine === "string" || typeof input.cmd === "string")
        return "command";
    return "tool";
}
/** Track work at the execution boundary. A selected mode, model prose or a requested tool
 * is not a started child. Never render content deltas, tool payloads or private IDs. */
export function workTracker(owner, redact, emit, selection) {
    const board = { owner, state: "running", at: Date.now(), files: 0, requests: 0, nodes: [] };
    const known = new Map();
    const archived = new Set();
    const managed = new Set();
    const age = () => Math.max(0, Date.now() - board.at);
    board.signal = "starting";
    board.lastSignal = board.at;
    const assistants = new Map();
    let seq = 0, ended = false, request = 0;
    let total = 0, runningTotal = 0;
    const snapshot = () => ({ ...board, runningTotal, nodes: board.nodes.map(node => ({ ...node })) });
    // The pane is only a window onto the task. Retain active operations privately
    // so a late update can bring one back into view without incrementing the total.
    function present(node) {
        if (!board.nodes.includes(node)) {
            if (board.nodes.length >= 64) {
                let index = board.nodes.findIndex(n => n.state !== "running" && n.kind !== "agent" && n.kind !== "workflow");
                if (index < 0)
                    index = board.nodes.findIndex(n => n.kind !== "agent" && n.kind !== "workflow");
                board.nodes.splice(Math.max(0, index), 1);
            }
            board.nodes.push(node);
        }
        if (total > 64)
            board.omitted = total - 64;
    }
    let lastSent = 0;
    const refresh = () => { if (!ended) {
        lastSent = Date.now();
        emit(snapshot());
    } };
    // The UI clock measures silence from the last real signal. Nothing here produces a heartbeat on a timer.
    const mark = (signal) => {
        const changed = board.signal !== signal;
        board.signal = signal;
        board.lastSignal = Date.now();
        return changed || Date.now() - lastSent >= 750;
    };
    const pulse = (signal) => { if (mark(signal))
        refresh(); };
    const clean = (v, limit = 96) => {
        if (typeof v !== "string" || !v.trim() || v.length > limit * 4 || /[\p{Cf}\p{Cc}<>@]|(?:https?:|[A-Za-z]:[\\/]|\/Users\/|\/home\/|~\/|[a-zA-Z0-9_-]{34,}|password|secret|token[:=]|api.key[:=])/iu.test(v))
            return;
        if (redact(v) !== v)
            return;
        const value = v.trim().replace(/\s+/gu, " ");
        return value.length <= limit ? value : value.slice(0, limit - 1) + "…";
    };
    const cleanFile = (raw) => {
        if (typeof raw !== "string")
            return;
        const name = raw.split(/[\\/]/u).at(-1);
        if (!name || /(?:^|[ ._-])(?:env|credentials?|secrets?|tokens?|passwords?|keystore|auth|private|service[-_]?account|keys?|id_rsa)(?:[ ._-]|$)|\.(?:pem|p12|pfx|gpg|kdbx)$/iu.test(name))
            return;
        return name && /^[\p{L}\d][\p{L}\d _.-]{0,62}$/u.test(name) ? clean(name, 64) : undefined;
    };
    function setModel(id) {
        if (typeof id !== "string" || id.includes("@"))
            return;
        const label = id.split("/").at(-1)?.replace(/:(?:free|extended)$/u, "");
        if (label && /^[a-z0-9][a-z0-9._-]{0,62}$/iu.test(label) && clean(label) === label)
            board.model = label;
    }
    setModel(selection);
    function add(key, kind, source, title, state = "running", queued = false, afterText) {
        if (ended || known.has(key) || archived.has(key) || !key)
            return;
        if (known.size >= 4096) {
            const older = [...known].find(([, n]) => n.state !== "running" && !board.nodes.includes(n));
            if (!older) {
                pulse("tool");
                return;
            }
            known.delete(older[0]);
            archived.add(older[0]);
            if (archived.size > 512)
                archived.delete(archived.values().next().value ?? "");
        }
        const started = age();
        const node = { id: ++seq, kind, state, source, started, updated: started, ...(queued ? { queued: true } : {}), ...(title ? { title } : {}) };
        if (afterText && afterText <= 1_000_000)
            node.afterText = afterText;
        mark("tool");
        total++;
        if (state === "running")
            runningTotal++;
        known.set(key, node);
        present(node);
        refresh();
    }
    function finish(key, state, result, stats) {
        const node = known.get(key);
        if (!node || ended || node.state !== "running")
            return;
        const before = [node.state, node.tokens, node.calls, node.result].join();
        node.state = state;
        if (result)
            node.result = result;
        if (record(stats)) {
            if (count(stats.total_tokens))
                node.tokens = stats.total_tokens;
            if (count(stats.tool_uses))
                node.calls = stats.tool_uses;
        }
        node.updated = age();
        if (state !== "running") {
            runningTotal--;
            delete node.queued;
        }
        present(node);
        const publish = mark("tool");
        if (publish || before !== [node.state, node.tokens, node.calls, node.result].join())
            refresh();
    }
    function issue(reason) {
        if (!board.problem && typeof reason === "string" && ["access", "client", "model", "mode", "incomplete", "oversize", "lost", "timed-out", "max_tokens", "max_turn_requests", "refusal", "cancelled", "empty", "rate_limited", "stream_broken", "stall", "network", "malformed", "http", "no_providers", "all_failed", "permission", "rpc"].includes(reason)) {
            board.problem = reason;
        }
    }
    function cli(row) {
        if (ended)
            return;
        if (row.type === "meter") {
            // A quota update isn't a new tool, message or sign of progress.
            const c = row.context;
            let changed = false;
            if (record(c) && (c.source === "input" || c.source === "window") && (count(c.tokens) || typeof c.percent === "number" && c.percent >= 0 && c.percent <= 100)) {
                board.context = { source: c.source, ...(count(c.tokens) ? { tokens: c.tokens } : {}),
                    ...(count(c.limit) && c.limit ? { limit: c.limit } : {}), ...(typeof c.percent === "number" && c.percent >= 0 && c.percent <= 100 ? { percent: c.percent } : {}) };
                changed = true;
            }
            const week = owner === "claude" ? localBalances({ week: row.week })?.week : undefined;
            if (week) {
                board.week = week;
                changed = true;
            }
            if (changed)
                refresh();
            return;
        }
        if (row.type === "problem") {
            issue(row.reason);
            return;
        }
        if (row.type === "lost" || row.type === "timed-out")
            issue(row.type);
        if (row.type === "message" || row.type === "plan" || row.type === "permission" || row.type === "allowed" || row.type === "declined" || row.type === "lost" || row.type === "timed-out") {
            pulse(row.type);
            return;
        }
        if (row.type === "confirmed-mode" && row.mode === "ultracode") {
            board.mode = "ultracode";
            refresh();
            return;
        }
        if (owner === "claude" && row.type === "confirmed-mode" && row.mode === "advisor" && (row.id === "claude-opus-5-5" || row.id === "claude-sonnet-5-5")) {
            board.advisor = row.id;
            refresh();
            return;
        }
        if (owner === "claude" && row.type === "advisor-block" && typeof row.id === "string" && row.id.length > 0 && row.id.length < 220) {
            const key = request + "/advisor/" + row.id;
            if (row.state === "running")
                add(key, "advisor", "claude", board.advisor === "claude-opus-5-5" ? "Opus 5.5" : board.advisor === "claude-sonnet-5-5" ? "Sonnet 5.5" : undefined);
            else if (row.state === "done" || row.state === "error" || row.state === "unconfirmed")
                finish(key, row.state);
            return;
        }
        if (row.type === "request-start") {
            const estimate = count(row.chars) ? packetEstimate(row.chars) : undefined;
            if (estimate)
                board.context = estimate;
            request++;
            board.requests = Math.max(request, board.requests);
            mark("sent");
            refresh();
            return;
        }
        if (owner === "claude" && row.type === "workflow-record" && typeof row.key === "string" && row.key.length <= 200) {
            const key = request + "/run/" + row.key;
            if (row.state === "running")
                add(key, "agent", "claude", clean(row.label, 76));
            if (row.state === "done" || row.state === "error" || row.state === "cancelled")
                finish(key, row.state, clean(row.result, 104));
            const node = known.get(key);
            if (node && row.state === "stats" && record(row.stats)) {
                if (count(row.stats.total_tokens))
                    node.tokens = row.stats.total_tokens;
                if (count(row.stats.tool_uses))
                    node.calls = row.stats.tool_uses;
                if (count(row.stats.duration))
                    node.duration = row.stats.duration;
                refresh();
            }
            return;
        }
        if (owner === "claude" && row.type === "claude-tool" && typeof row.id === "string" && row.id && row.id.length <= 160) {
            const key = request + "/tool/" + row.id;
            if (row.state === "done" || row.state === "error")
                finish(key, row.state);
            else if (typeof row.name === "string" && row.name.length < 80) {
                const kind = toolKind(row.name);
                const hint = kind === "command" ? commandHint(row.command) : undefined;
                const file = kind === "read" || kind === "write" || kind === "search" ? cleanFile(row.file) : undefined;
                add(key, hint?.kind ?? kind, "claude", file ?? cleanFile(hint?.file) ?? hint?.title);
            }
            return;
        }
        if (owner === "claude" && row.type === "system") {
            if (typeof row.task_id !== "string" || !row.task_id || row.task_id.length > 220)
                return;
            const key = request + "/" + row.task_id;
            if (row.subtype === "task_started") {
                if (row.task_type === "local_agent")
                    add(key, "agent", "claude", clean(row.description, 76));
                else if (row.task_type === "local_workflow")
                    add(key, "workflow", "claude", clean(row.workflow_name, 70));
                else if (row.task_type === "local_bash")
                    add(key, "command", "claude");
            }
            if (row.subtype === "task_progress")
                finish(key, "running", undefined, row.usage);
            if (row.subtype === "task_notification") {
                const state = row.status === "completed" ? "done" : row.status === "failed" ? "error" : row.status === "stopped" ? "cancelled" : undefined;
                if (state)
                    finish(key, state, known.get(key)?.kind === "workflow" ? undefined : clean(row.summary, 118), row.usage);
            }
        }
        if (owner === "codex" && record(row.item) && typeof row.item.id === "string" && row.item.id.length <= 160) {
            const item = row.item;
            const key = request + "/" + String(item.id);
            if (item.type === "collab_tool_call" && item.tool === "spawn_agent" && row.type === "item.completed" && Array.isArray(item.receiver_thread_ids)) {
                for (const v of item.receiver_thread_ids)
                    if (typeof v === "string" && v.length <= 160)
                        add("child/" + v, "agent", "codex");
            }
            if (item.type === "collab_tool_call" && record(item.agents_states)) {
                for (const [id, entry] of Object.entries(item.agents_states))
                    if (record(entry)) {
                        if (entry.status === "completed")
                            finish("child/" + id, "done");
                        if (entry.status === "errored")
                            finish("child/" + id, "error");
                    }
            }
            if (typeof item.type !== "string" || !["command_execution", "file_change", "web_search", "mcp_tool_call"].includes(item.type))
                return;
            if (row.type === "item.started" || row.type === "item.completed") {
                const hint = item.type === "command_execution" ? commandHint(item.command) : undefined;
                const path = item.type === "file_change" && Array.isArray(item.changes) && record(item.changes[0]) ? cleanFile(item.changes[0].path) : undefined;
                add(key, hint?.kind ?? toolKind(item.type), "codex", hint?.title ?? cleanFile(hint?.file) ?? path);
            }
            if (row.type === "item.completed")
                finish(key, item.status === "failed" || typeof item.exit_code === "number" && item.exit_code !== 0 ? "error" : "done");
        }
        if ((owner === "grok" || owner === "agy" || owner === "opencode" || owner === "muse") && typeof row.toolCallId === "string" && row.toolCallId && row.toolCallId.length <= 160) {
            if (row.sessionUpdate !== "tool_call" && row.sessionUpdate !== "tool_call_update")
                return;
            if (row.kind === "think")
                return;
            const key = "client/" + row.toolCallId;
            if (archived.has(key))
                return;
            const prior = known.get(key);
            const data = record(row.rawInput) ? row.rawInput : {};
            const supplied = acpKind(row, data);
            const kind = supplied !== "tool" ? supplied : prior?.kind ?? "tool";
            const file = Array.isArray(row.locations) && record(row.locations[0]) ? row.locations[0].path : undefined;
            const hint = kind === "command" || kind === "tool" ? commandHint(data.command ?? data.CommandLine ?? data.cmd) : undefined;
            const title = kind === "write" || kind === "read" || kind === "search" ?
                cleanFile(file ?? data.file_path ?? data.path ?? data.filePath ?? data.Path ?? data.TargetFile ?? data.AbsolutePath) : hint?.title;
            const status = row.status === "completed" ? "done" : row.status === "failed" ? "error" : row.status === "cancelled" ? "cancelled" : "running";
            if (!prior) {
                if (row.sessionUpdate === "tool_call_update" && kind === "tool" && status === "running" && row.status !== "in_progress" && row.status !== "pending")
                    return;
                add(key, hint?.kind ?? kind, "acp", title, status, row.status === "pending", count(row.afterText) ? row.afterText : undefined);
                return;
            }
            if (prior.state !== "running")
                return;
            const old = prior.kind + "/" + prior.title + "/" + String(prior.queued);
            if (prior.kind === "tool" || hint?.kind === "check")
                prior.kind = hint?.kind ?? kind;
            if (title)
                prior.title = title;
            if (row.status === "in_progress")
                delete prior.queued;
            if (status !== "running") {
                finish(key, status);
                return;
            }
            // Partial updates (including output) are progress. Never retain their payload.
            if (old !== prior.kind + "/" + prior.title + "/" + String(prior.queued) || row.status === "in_progress" || Array.isArray(row.content) && row.content.length) {
                prior.updated = age();
                present(prior);
                if (mark("tool") || old !== prior.kind + "/" + prior.title + "/" + String(prior.queued))
                    refresh();
            }
        }
    }
    function observe(event) {
        if (ended)
            return;
        switch (event.type) {
            case "error":
                issue(event.error.kind);
                break;
            case "answer":
                if (owner === "freevibe") {
                    setModel(event.origin.model);
                    refresh();
                }
                break;
            case "text":
                if (event.text && owner !== "grok" && owner !== "agy" && owner !== "opencode" && owner !== "muse")
                    pulse("message");
                break;
            case "tool-output":
                if (known.get("tool/" + event.callId)?.state === "running" && event.line)
                    pulse("tool");
                break;
            case "tool-start": {
                let kind = toolKind(event.name);
                let title;
                if (kind === "read" || kind === "write" || kind === "command")
                    try {
                        const data = JSON.parse(event.call.args);
                        if (record(data)) {
                            if (kind === "command") {
                                const hint = commandHint(data.command);
                                kind = hint?.kind ?? kind;
                                title = hint?.title;
                            }
                            else
                                title = cleanFile(data.path);
                        }
                    }
                    catch { /* no preview */ }
                add("tool/" + event.call.id, kind, "freevibe", title);
                break;
            }
            case "tool-end":
                if (event.result.ok && !event.declined && event.result.diff && known.get("tool/" + event.callId)?.kind === "write") {
                    managed.add(event.result.diff.path);
                    verified([...managed]);
                }
                finish("tool/" + event.callId, event.declined ? "denied" : event.result.ok ? "done" : "error");
                break;
            case "subtask-start": {
                const key = "child/" + String(++seq);
                assistants.set(event.role, [...(assistants.get(event.role) ?? []), key]);
                add(key, "agent", "freevibe", clean(event.role, 48));
                break;
            }
            case "subtask-end": {
                const key = assistants.get(event.role)?.shift();
                if (key)
                    finish(key, event.ok ? "done" : "error", clean(event.summary, 112));
                break;
            }
            case "advisor":
                if (!board.nodes.some(n => n.kind === "advisor" && n.state === "running"))
                    add("advice/" + (++seq), "advisor", "freevibe", clean(event.model, 56), "done");
                break;
            case "countdown": {
                if (event.reason === "rate_limited" && event.secondsLeft > 0 && event.secondsLeft <= 120) {
                    board.retryIn = event.secondsLeft;
                    refresh();
                }
                break;
            }
            case "turn-end":
                delete board.retryIn;
                if (event.summary.filesChanged.length)
                    verified(event.summary.filesChanged.map(change => change.path));
                board.requests = event.summary.requests;
                break;
            case "attempt":
                delete board.retryIn;
                if (owner === "freevibe") {
                    board.requests++;
                    mark("sent");
                    refresh();
                }
                break;
        }
    }
    function close(aborted, stopped) {
        if (!ended) {
            delete board.retryIn;
            delete board.steer;
            board.state = aborted || stopped === "user" ? "cancelled" : stopped === "done" ? "done" : stopped ? "error" : "unconfirmed";
            if (board.state === "done" || board.state === "cancelled")
                delete board.problem;
            board.duration = Math.max(0, Date.now() - board.at);
            runningTotal = 0;
            for (const row of known.values())
                if (row.state === "running")
                    row.state = board.state === "cancelled" ? "cancelled" : "unconfirmed";
            refresh();
            ended = true;
        }
        return snapshot();
    }
    function verified(paths, partial = false) {
        if (ended)
            return;
        const names = paths.map(cleanFile).filter((s) => s !== undefined).slice(-3);
        const changed = paths.length !== board.files || names.join("/") !== (board.recentFiles ?? []).join("/") || !!board.partial !== partial;
        board.files = paths.length;
        if (names.length)
            board.recentFiles = names;
        else
            delete board.recentFiles;
        if (partial)
            board.partial = true;
        else
            delete board.partial;
        if (changed)
            refresh();
    }
    function observed(paths, partial = false) {
        if (ended)
            return;
        const edits = board.nodes.filter(r => r.kind === "write" && r.source !== "freevibe");
        for (const [index, path] of paths.entries()) {
            const name = cleanFile(path);
            const entry = edits.find(n => n.title && n.title === name) ?? edits.find(n => !n.title && n.state !== "error");
            if (entry) {
                entry.title = name;
                if (entry.state === "running")
                    entry.state = "done";
            }
            else
                add("native/" + index, "write", owner === "codex" ? "codex" : owner === "claude" ? "claude" : "acp", name, "done");
        }
        verified(paths, partial);
        refresh();
    }
    function steering(offer) {
        if (ended || owner !== "grok")
            return;
        if (offer)
            board.steer = offer;
        else
            delete board.steer;
        // A client capability is not activity from the model. Leave lastSignal untouched.
        refresh();
    }
    return { cli, observe, observed, verified, snapshot, close, steering, begin: refresh };
}
