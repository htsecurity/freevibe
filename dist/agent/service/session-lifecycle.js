import { historyMayHaveChanged } from "../permissions/changes.js";
import { previousSession } from "./handoff.js";
/** A gateway restart failed: restarted() rejects with it; the clients were already told (an `info` error). */
export class RestartFailedError extends Error {
    constructor(cause) {
        super("The gateway restart failed.", { cause });
        this.name = "RestartFailedError";
    }
}
const RESTART_OK = { ok: true };
export function createSessionLifecycle(deps) {
    const { port, changes } = deps;
    const inputSlot = () => deps.inputSlot?.() ?? "free";
    let pending;
    /** The restart running now; it never rejects (a failure is its outcome). */
    let restarting;
    /** How the last restart ended, kept until the next one starts: restarted() asked for after it ended still reports it. */
    let last = RESTART_OK;
    /** The service closed: a resume still running gives back the writer it took (S6-R3-03). */
    let closed = false;
    const openSession = async (history, writer, preserveGrants) => {
        if (!preserveGrants) {
            changes.forgetRisk();
            deps.forgetSessionGrants();
        }
        await port.open(history, writer, preserveGrants);
        if (!preserveGrants)
            deps.emit({ type: "session-opened", id: port.current()?.id ?? "", resumed: writer !== undefined });
    };
    const resume = async (id) => {
        if (port.chatOnly)
            return { status: "refused", code: "chat-only" };
        const resumed = await port.store().resume(id, { projectRoot: port.root, markLedgerStale: () => { } });
        if (!resumed.ok)
            return { status: "refused", code: resumed.reason };
        // Closed while the conversation was read or opened: nothing may keep its lock (S6-R3-03).
        const closedNow = async () => {
            if (!closed)
                return undefined;
            await resumed.writer.release().catch(() => undefined);
            return { status: "refused", code: "closed" };
        };
        const before = await closedNow();
        if (before !== undefined)
            return before;
        // A resumed session whose AI wrote files: those files are on disk, so Auto asks before running them.
        if (historyMayHaveChanged(resumed.session.entries))
            changes.note();
        await openSession(resumed.session.entries, resumed.writer, false);
        return (await closedNow()) ?? { status: "resumed", id: resumed.session.id, session: resumed.session };
    };
    const startRestart = () => {
        last = RESTART_OK;
        // A failure is caught here (S3-R3-02): reported to the clients and kept as the outcome restarted() reads.
        const outcome = deps.activity.run("restart", () => port.restart()).then(() => RESTART_OK, (error) => {
            deps.failed?.(error);
            return { ok: false, error: new RestartFailedError(error) };
        });
        // Cleared by identity: a restart chained from activityEnded must not be wiped by the previous one's finally.
        const mine = outcome.then((ended) => {
            if (restarting === mine) {
                restarting = undefined;
                last = ended;
            }
            return ended;
        });
        restarting = mine;
        return mine;
    };
    const continueLatest = async () => {
        if (port.chatOnly)
            return { status: "none" };
        const previous = previousSession(await port.store().list(port.root), port.current()?.id);
        return previous ? resume(previous.id) : { status: "none" };
    };
    const start = async (options) => {
        const sandbox = options.enterSandbox === true && port.enterSandbox ? await port.enterSandbox() : undefined;
        if (port.current() === undefined)
            await openSession([], undefined, false);
        const resumed = options.continueLast === true ? await continueLatest() : { status: "none" };
        if (options.announce !== false)
            deps.announce();
        return { sandbox, resumed };
    };
    return {
        openSession,
        start,
        async newSession() {
            await openSession([], undefined, false);
            return { status: "applied" };
        },
        resume,
        continueLatest,
        requestRestart() {
            const slot = inputSlot();
            // S3-C1-02: not gated on `restarting`. It outlives the restart's activity only until its outcome is recorded; a
            // restart asked for in that gap (an input the activity's end started, a retry from the failure's info) runs now.
            if (deps.activity.current() === undefined && slot !== "other") {
                const started = startRestart();
                // A restart another client asked for while this input held the slot: this one starts after it was asked, so it serves both.
                if (pending !== undefined) {
                    const { release } = pending;
                    pending = undefined;
                    void started.then(release);
                }
                return "now";
            }
            const byInput = slot === "own" || slot === "own-aborted";
            if (pending === undefined) {
                let release = () => undefined;
                const done = new Promise((resolve) => { release = resolve; });
                pending = { done, release, byInput };
            }
            else if (byInput && !pending.byInput) {
                pending = { ...pending, byInput };
            }
            return "after-turn";
        },
        async restarted() {
            // S3-C1-01: the running input never waits on a restart another client asked for, which waits for that input's release.
            const slot = inputSlot();
            const ownInput = slot === "own" || slot === "own-aborted";
            const waiting = pending !== undefined && (pending.byInput || !ownInput) ? pending.done : undefined;
            const outcome = await (waiting ?? restarting ?? last);
            if (!outcome.ok)
                throw outcome.error;
        },
        close() {
            closed = true;
            pending?.release(RESTART_OK);
            pending = undefined;
        },
        activityEnded() {
            if (pending === undefined || deps.activity.current() !== undefined)
                return;
            // S3-C1-01: the hook runs in the input's own async context, so "an input runs" is read context-free (not "other").
            if (!pending.byInput && inputSlot() !== "free")
                return;
            const { release } = pending;
            pending = undefined;
            void startRestart().then(release);
        },
    };
}
