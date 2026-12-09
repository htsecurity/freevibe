/**
 * The child session behind `run_subtask`: a short session on the parent's executor, with its own step
 * cap, that answers its loop questions with "continue" itself (permissions go to the app's prompt). It bills
 * the parent's spend meter, so a subtask counts toward `/maxcost` and stops at it like the parent does, with the
 * app's free check (freeModel, paidModel, costOf: a model known to be paid is never free here either). The
 * one question it does ask is the app's $5 spend checkpoint, shared with the parent (review B-1: three subtasks in one
 * answer used to spend $15 before the first ask): it goes to the app's card, and the app ends the whole turn
 * on «Parar». A runner without `spendCheckpoint` (headless) builds children that never ask it.
 */
import { createAgentSession } from "./loop.js";
/** Requests a subtask may make. */
export const SUBTASK_STEP_CAP = 10;
/** The app's checkpoint question for a child: anything but «Seguir» also ends the parent's turn (`endTurn`). */
export function turnEndingAsk(ask, endTurn) {
    return async (question) => {
        const answer = await ask(question);
        if (answer.kind !== "continue")
            endTurn();
        return answer;
    };
}
/** The last non-empty assistant text of the child, else a one-line status. */
function childReport(history, fallback) {
    const last = [...history].reverse().find((entry) => entry.role === "assistant" && entry.text.trim().length > 0);
    return last !== undefined && last.role === "assistant" ? last.text : fallback;
}
/**
 * The app's permission prompt as a subtask's child asks it: a web address names the subtask that wants it
 * (web spec §3.4 F8, P50: "Lo pide: subtarea {n}"); other requests pass unchanged.
 */
export function subtaskAsk(askPermission, subtask) {
    return (request) => askPermission(request.kind === "web" ? { ...request, subtask } : request);
}
export function subtaskChildRunner(deps) {
    const { askPermission, onEvent, spendCheckpoint: spend, ...shared } = deps;
    const ask = async (question) => spend !== undefined && question.kind === "spend-checkpoint" ? spend.ask(question) : { kind: "continue" };
    /** Subtasks run so far by this runner (one per session): the next one's number. */
    let started = 0;
    return async ({ role, task, model, mode, signal }) => {
        started += 1;
        const host = {
            emit: (event) => onEvent?.(event),
            askPermission: subtaskAsk(askPermission, started),
            ask,
        };
        // A subtask stays short: its cap never grows, and its last request wraps up into the report.
        const checkpoint = spend === undefined ? {} : { spendCheckpoint: spend.checkpoint };
        const child = await createAgentSession({ ...shared, ...checkpoint, host, mode, model, stepCap: SUBTASK_STEP_CAP, stepCapHard: true });
        try {
            const summary = await child.runTurn(task, signal);
            const output = childReport(child.history(), `Subtask (${role}) finished (${summary.stoppedBy ?? "done"}).`);
            return { ok: summary.stoppedBy === "done" || summary.stoppedBy === undefined, model, output, requests: summary.requests };
        }
        finally {
            child.close();
        }
    };
}
