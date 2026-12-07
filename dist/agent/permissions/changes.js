export function createChangeTracker(initiallyChanged = false) {
    let written = initiallyChanged;
    let riskAccepted = false;
    return {
        changed: () => written && !riskAccepted,
        note: () => {
            written = true;
        },
        approved: () => {
            written = false;
        },
        acceptRisk: () => {
            riskAccepted = true;
        },
        forgetRisk: () => {
            riskAccepted = false;
        },
    };
}
const MAY_CHANGE = new Set(["write_file", "edit_file", "run_command", "run_subtask"]);
/** A resumed history in which the AI wrote a file, ran a command or a subtask: its changes are on disk now. */
export function historyMayHaveChanged(history) {
    return history.some((entry) => entry.role === "assistant" && entry.toolCalls.some((call) => MAY_CHANGE.has(call.name)));
}
