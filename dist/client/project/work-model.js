export const owner = { claude: "Claude Code", codex: "Codex", grok: "Grok Build", agy: "Antigravity", opencode: "OpenCode", muse: "Muse Code", freevibe: "Freevibe" };
export const jobs = {
    workflow: ["Flujo de trabajo", "Workflow"], agent: ["Subagente", "Subagent"], read: ["Leer", "Read"], write: ["Editar", "Edit"],
    check: ["Comprobar", "Check"], command: ["Comando", "Command"], search: ["Buscar", "Search"], connect: ["Herramienta MCP", "MCP tool"],
    advisor: ["Asesor", "Advisor"], tool: ["Herramienta", "Tool"],
};
export const states = {
    running: ["En curso", "In progress"], done: ["Terminada", "Complete"], error: ["Con errores", "Error"], cancelled: ["Detenida", "Stopped"],
    denied: ["Sin permiso", "Denied"], unconfirmed: ["Sin confirmar", "Unconfirmed"],
};
const str = (v) => typeof v === "string" && v.length <= 160;
const num = (v) => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const record = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const valid = (v) => str(v) && Object.hasOwn(states, v);
const percent = (v) => typeof v === "number" && v >= 0 && v <= 100;
export function weekOf(v) {
    return record(v) && v.minutes === 10080 && percent(v.used) && num(v.at) && (v.reset === undefined || num(v.reset));
}
const contextOf = (v) => record(v) && (v.source === "window" || v.source === "input" || v.source === "estimate")
    && (num(v.tokens) || percent(v.percent)) && (v.tokens === undefined || num(v.tokens)) && (v.percent === undefined || percent(v.percent))
    && (v.limit === undefined || num(v.limit) && v.limit > 0);
export function workOf(v) {
    if (!record(v) || !num(v.at) || !num(v.files) || !num(v.requests) || !str(v.owner) || !Object.hasOwn(owner, v.owner) || !valid(v.state)
        || v.steer !== undefined && (!record(v.steer) || v.owner !== "grok" || v.state !== "running" || !str(v.steer.id) || !/^[a-f0-9-]{36}$/u.test(v.steer.id)
            || v.steer.model !== undefined && !str(v.steer.model) || v.steer.level !== undefined && !str(v.steer.level))
        || v.context !== undefined && !contextOf(v.context) || v.week !== undefined && !weekOf(v.week)
        || v.runningTotal !== undefined && !num(v.runningTotal)
        || v.lastSignal !== undefined && !num(v.lastSignal) || v.omitted !== undefined && !num(v.omitted) || v.partial !== undefined && typeof v.partial !== "boolean"
        || v.recentFiles !== undefined && (!Array.isArray(v.recentFiles) || v.recentFiles.length > 3 || !v.recentFiles.every(str))
        || v.problem !== undefined && (!str(v.problem) || !["access", "client", "model", "mode", "incomplete", "oversize", "lost", "timed-out", "max_tokens", "max_turn_requests", "refusal", "cancelled", "empty", "rate_limited", "stream_broken", "stall", "network", "malformed", "http", "no_providers", "all_failed", "permission", "rpc"].includes(v.problem))
        || v.signal !== undefined && (!str(v.signal) || !["starting", "sent", "message", "tool", "permission", "allowed", "declined", "plan", "lost", "timed-out"].includes(v.signal))
        || v.advisor !== undefined && v.advisor !== "claude-sonnet-5-5" && v.advisor !== "claude-opus-5-5"
        || v.model !== undefined && (!str(v.model) || !/^[a-z0-9][a-z0-9._-]{0,62}$/iu.test(v.model))
        || v.retryIn !== undefined && (!num(v.retryIn) || Number(v.retryIn) > 120)
        || v.duration !== undefined && !num(v.duration) || v.mode !== undefined && v.mode !== "ultracode" || !Array.isArray(v.nodes) || v.nodes.length > 64)
        return;
    if (!v.nodes.every(n => record(n) && num(n.id) && str(n.kind) && Object.hasOwn(jobs, n.kind) && valid(n.state) && str(n.source)
        && ["acp", "claude", "codex", "freevibe"].includes(n.source) && (n.title === undefined || str(n.title)) && (n.result === undefined || str(n.result))
        && (n.afterText === undefined || num(n.afterText) && n.afterText <= 1_000_000)
        && (n.started === undefined || num(n.started)) && (n.updated === undefined || num(n.updated)) && (n.queued === undefined || typeof n.queued === "boolean")
        && (n.duration === undefined || num(n.duration)) && (n.tokens === undefined || num(n.tokens)) && (n.calls === undefined || num(n.calls))))
        return;
    return v;
}
export function modelTitle(board) {
    const fallback = owner[board.owner];
    if (!board.model)
        return fallback;
    const model = board.model.toLowerCase();
    const match = /^claude-(haiku|opus|sonnet)-(\d)(?:-(\d{1,2}))?(?:-\d{8})?$/u.exec(model);
    if (match?.[1])
        return "Claude " + match[1].slice(0, 1).toUpperCase() + match[1].slice(1) + " " + match[2] + (match[3] ? "." + match[3] : "");
    if (!/^(?:gemini|gpt|grok)-\d/u.test(model))
        return fallback;
    const name = model.split("-").map(part => part === "gpt" ? "GPT" : part.slice(0, 1).toUpperCase() + part.slice(1)).join(" ");
    return name.length <= 36 ? name : fallback;
}
/** Validate a small sidebar snapshot without carrying history or file names between chats. */
export function sessionActivityOf(v) {
    if (!record(v))
        return;
    const board = workOf({ owner: v.owner, state: v.state, at: v.at, files: v.files, model: v.model, nodes: [], requests: 0 });
    if (!board)
        return;
    return { owner: board.owner, state: board.state, at: board.at, files: board.files, ...(board.model ? { model: board.model } : {}) };
}
