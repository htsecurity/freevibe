import { record } from "./limits.js";
import { run } from "./process.js";
export function versionSupport(version) {
    const match = typeof version === "string" && /^(\d+)\.(\d+)\.(\d+)(?:[-+ ].*)?$/u.exec(version);
    if (!match)
        return "unknown";
    const major = Number(match[1]), minor = Number(match[2]), patch = Number(match[3]);
    if (major > 2 || major === 2 && (minor > 1 || minor === 1 && patch >= 284))
        return "session";
    return major === 2 && minor === 1 && patch >= 203 ? "xhigh" : "upgrade";
}
/** Catalog hints only. Re-check the actual client settings with the requested model prior to use. */
export function workflowStatus(row, details) {
    if (!row.levels.includes("xhigh"))
        return "model";
    const support = versionSupport(details.claude_code_version);
    if (support === "unknown" || support === "upgrade")
        return support;
    if (process.env.CLAUDE_CODE_DISABLE_WORKFLOWS === "1" || details.ultracodeAvailable === false)
        return "disabled";
    if (Array.isArray(details.commands) && !details.commands.some(c => record(c) && (c.name === "workflow-authoring" || c.name === "deep-research")))
        return "disabled";
    return support;
}
export class WorkflowUnavailable extends Error {
    constructor() { super("Claude Code did not confirm the requested workflow setting."); }
}
/** Sends a control request only, without any task text. Never log the settings reply. */
export async function confirmOptions(client, project, args, model, signal) {
    if ((!model.ultracode && !model.advisor) || signal.aborted || (model.ultracode && process.env.CLAUDE_CODE_DISABLE_WORKFLOWS === "1"))
        return false;
    let response = "";
    try {
        const status = await run({ client, project, signal, ms: 12_000,
            args: [...args, "--input-format", "stream-json"],
            input: JSON.stringify({ type: "control_request", request_id: "fv-workflow", request: { subtype: "get_settings" } }) + "\n",
            out: chunk => (response += chunk).length <= 1_048_576,
        });
        if (status !== 0 || signal.aborted)
            return false;
        for (const line of response.trim().split("\n")) {
            const row = JSON.parse(line);
            if (!record(row) || row.type !== "control_response" || !record(row.response))
                continue;
            const reply = row.response;
            if (reply.request_id !== "fv-workflow" || reply.subtype !== "success" || !record(reply.response))
                continue;
            const { applied, effective } = reply.response;
            if (!record(applied) || applied.model !== model.id)
                return false;
            if (model.advisor && (applied.advisor !== model.advisor || !record(effective) || effective.advisorModel !== model.advisor))
                return false;
            if (!model.ultracode)
                return !!model.advisor;
            if (record(effective) && effective.disableWorkflows === true)
                return false;
            if (applied.ultracodeAvailable === false || applied.ultracode !== true)
                return false;
            return model.ultracode === "session" ? applied.ultracodeAvailable === true : applied.effort === "xhigh";
        }
    }
    catch { /* Older clients may omit the confirmation. Never send the task as a fallback. */ }
    return false;
}
