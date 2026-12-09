function optionsOf(options) {
    return typeof options === "boolean" ? { initial: { written: options, riskAccepted: false, epochs: {} } } : options;
}
export function createChangeTracker(options = false) {
    const { initial, shared } = optionsOf(options);
    let written = initial?.written ?? false;
    let riskAccepted = initial?.riskAccepted ?? false;
    let count = 0;
    const restoredBase = { epochs: initial?.epochs ?? {}, ownBumps: 0 };
    const cross = { base: restoredBase, seen: restoredBase, foreign: false, other: undefined };
    // One chain for bumps and looks, so a look never lands between a bump's file write and its own count.
    let chain = Promise.resolve();
    const enqueue = (step) => {
        chain = chain.then(step).catch(() => {
            cross.foreign = true;
        });
        return chain;
    };
    if (shared && initial === undefined) {
        // The creation snapshot: a fresh tracker starts from today's rule; an epoch that advances later counts.
        void enqueue(async () => {
            const now = await shared.snapshot();
            cross.base = now;
            cross.seen = now;
        });
    }
    // A look adopts what the user was asked about: the epochs seen by the last refresh, never a later read.
    const adoptSeen = () => {
        cross.base = cross.seen;
        cross.foreign = false;
    };
    return {
        crossProcess: shared !== undefined,
        changed: () => (written && !riskAccepted) || cross.foreign || cross.other !== undefined,
        note: () => {
            written = true;
            count += 1;
            if (shared)
                void enqueue(() => shared.bump());
        },
        approved: () => {
            written = false;
            adoptSeen();
        },
        acceptRisk: () => {
            riskAccepted = true;
            adoptSeen();
        },
        forgetRisk: () => {
            riskAccepted = false;
        },
        writes: () => count,
        state: () => ({ written: written || cross.foreign, riskAccepted: riskAccepted && !cross.foreign, epochs: cross.base.epochs }),
        refresh: () => {
            if (!shared)
                return Promise.resolve();
            return enqueue(async () => {
                const looked = await shared.observe(cross.base);
                cross.seen = looked.snapshot;
                if (looked.advanced)
                    cross.foreign = true;
                const [first] = await shared.otherAgents();
                cross.other = first === undefined ? undefined : { client: first.client, since: first.since };
            });
        },
        otherAgent: () => cross.other,
        settled: () => chain,
    };
}
const MAY_CHANGE = new Set(["write_file", "edit_file", "run_command", "run_subtask"]);
/** A resumed history in which the AI wrote a file, ran a command or a subtask: its changes are on disk now. */
export function historyMayHaveChanged(history) {
    return history.some((entry) => entry.role === "assistant" && entry.toolCalls.some((call) => MAY_CHANGE.has(call.name)));
}
