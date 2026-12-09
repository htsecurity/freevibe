import { revealText } from "./reveal.js";
/** The files the card names (the newest last). */
const SHOWN_FILES = 8;
/** One catalogue key per TurnSummary `stoppedBy` value. */
const ENDED = {
    done: "handoffEndDone",
    user: "handoffEndUser",
    error: "handoffEndError",
    "step-cap": "handoffEndStepCap",
    quota: "handoffEndQuota",
    requests: "handoffEndRequests",
    deadline: "handoffEndDeadline",
    stuck: "handoffEndStuck",
    "sandbox-lost": "handoffEndSandboxLost",
    budget: "handoffEndBudget",
};
/** How the turn ended in words; a code this page does not know yet is shown spelled out. */
function endedWords(ended, t) {
    const key = Object.hasOwn(ENDED, ended) ? ENDED[ended] : undefined;
    return key !== undefined ? t(key) : revealText(ended);
}
export function handoffRows(handoff, t) {
    const rows = [
        handoff.objective !== "" ? t("handoffObjective", { o: revealText(handoff.objective) }) : undefined,
        handoff.files.length > 0 ? t("handoffFiles", { f: handoff.files.slice(-SHOWN_FILES).map(revealText).join(", ") }) : undefined,
        handoff.failing !== undefined ? t("handoffFailing", { c: revealText(handoff.failing.command), e: revealText(handoff.failing.error) }) : undefined,
        t("handoffEnded", { e: endedWords(handoff.ended, t) }),
    ];
    return rows.filter((row) => row !== undefined);
}
