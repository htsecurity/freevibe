/** The state to speak now; the caller writes the region only when it differs from `previous`. */
export function nextLiveSay(previous, facts) {
    if (facts === undefined)
        return "";
    if (facts.pending > 0)
        return "waiting";
    if (facts.turnActive)
        return "working";
    return previous === "" ? "" : "finished";
}
const KEYS = { working: "liveSayWorking", waiting: "liveWaiting", finished: "liveSayFinished" };
export function liveSayKey(say) {
    return KEYS[say];
}
