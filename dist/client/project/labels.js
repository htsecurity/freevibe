/**
 * The words of the project page's live values, as message keys (web spec §5.2 composer controls, §5.3 turn
 * summary, owner rule §12): Modo (with the amber "Auto en tu ordenador" chip while Auto runs outside the
 * sandbox), Esfuerzo, Modelo ("Automático" on the automatic route) and where the agent runs. Only what the
 * snapshot says: an absent value stays undefined and the page shows a dash, never a default. Pure.
 */
import { modelTitle, owner } from "./work-model.js";
/** Show the selected account once, keeping the provider and served model for other routes. */
export function originName(origin) {
    const name = origin.served ?? origin.model;
    if (name === "account/claude" && origin.provider === "claude")
        return "Claude";
    if (name === "account/codex" && origin.provider === "codex")
        return "Codex";
    if (Object.hasOwn(owner, origin.provider) && origin.provider !== "freevibe") {
        const provider = origin.provider;
        const label = modelTitle({ owner: provider, model: name });
        return label !== owner[provider] ? label : owner[provider] + " › " + name;
    }
    return `${origin.provider} › ${name}`;
}
export const MODE_KEYS = {
    ask: "modeAsk",
    "auto-edit": "modeAutoEdit",
    auto: "modeAuto",
    plan: "modePlan",
    full: "modeFull",
    "accept-all": "modeAcceptAll",
};
export const EFFORT_KEYS = { low: "effortLow", medium: "effortMedium", high: "effortHigh", max: "effortMax" };
/** The agent routes of the model picker (agent-routes.ts AGENT_ROUTES), by their picker names. */
export const ROUTE_KEYS = {
    "freevibe/agent": "modelAuto",
    "freevibe/agent-fast": "modelAutoFast",
    "freevibe/agent-reasoning": "modelAutoReasoning",
    "freevibe/agent-private": "modelPrivate",
    "freevibe/agent-local": "modelLocal",
};
export function controlsOf(status) {
    if (status === undefined)
        return { mode: undefined, autoHost: false, effort: undefined, model: undefined, where: undefined };
    const route = ROUTE_KEYS[status.model];
    return {
        mode: MODE_KEYS[status.mode],
        // Chat-only runs no command, so Auto there is not "on your computer" (S6-R1-05).
        autoHost: status.mode === "auto" && status.sandbox === undefined && status.chatOnly !== true,
        effort: status.effort !== undefined ? EFFORT_KEYS[status.effort] : undefined,
        // R2: the session holds a route it may not run with the team off; it has no model yet (the TUI's «Sin modelo»).
        model: status.noModel === true ? { key: "ctlNoModel" } : route !== undefined ? { key: route } : { text: status.model },
        where: status.sandbox === undefined ? "locHost" : status.sandbox === "online" ? "locSandboxOnline" : "locSandboxOffline",
    };
}
function counted(n, one, many) {
    if (n === 0)
        return undefined;
    return n === 1 ? [one] : [many, { n }];
}
function ending(stoppedBy) {
    if (stoppedBy === undefined || stoppedBy === "done")
        return ["summaryDone"];
    if (stoppedBy === "user")
        return ["summaryStopped"];
    if (stoppedBy === "error")
        return ["summaryError"];
    return ["summaryOther", { r: stoppedBy }];
}
/** "3 archivos · 7 peticiones · 42 s · terminado" (§5.3). */
export function summaryParts(summary) {
    return [
        counted(summary.filesChanged.length, "summaryFile", "summaryFiles"),
        counted(summary.requests, "summaryRequest", "summaryRequests"),
        counted(summary.commandsRun, "summaryCommand", "summaryCommands"),
        ["ms", summary.ms],
        ending(summary.stoppedBy),
    ].filter((part) => part !== undefined);
}
