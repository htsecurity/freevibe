const key = (item) => JSON.stringify([item.path, item.rule]);
const keys = (mark) => new Set(mark.signals.map(key));
/** Compare a rule per file, never raw snippets. A moved line is not a new problem.
 * Incomplete reads cannot establish that a previous warning disappeared.
 */
export function checkpoint(state, previous = []) {
    const current = new Map();
    for (const { path, rule } of state.findings)
        current.set(key({ path, rule }), { path, rule });
    const signals = Array.from(current.values());
    const history = previous.map(keys);
    const firstSeen = [], returned = [], missing = [];
    for (const item of signals) {
        const id = key(item);
        const seen = history.findIndex(active => active.has(id));
        if (seen === -1)
            firstSeen.push(item);
        else if (seen > 0 && previous.slice(0, seen).some(mark => !mark.partial))
            returned.push(item);
    }
    const last = previous[0];
    if (!state.partial && last && !last.partial) {
        for (const item of last.signals)
            if (!current.has(key(item)))
                missing.push(item);
    }
    const first = state.findings[0];
    const location = first ? first.path + (first.line ? ":" + first.line : "") : state.changes[0]?.path ?? "";
    return { time: Date.now(), revision: state.revision, total: state.total, count: state.findings.length,
        partial: state.partial, location, signals, firstSeen, returned, missing };
}
