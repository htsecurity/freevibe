/**
 * The service's one activity (web spec §1.4 "One activity per service"): a turn, compact, plan, advisor,
 * the user's `!` command, a sandbox open or a restart. A second one while one runs is refused, so neither
 * client can start two; input that arrives meanwhile goes to the type-ahead queue (input-queue.ts).
 * `abort()` is Esc: it aborts the running activity's signal (the service then cancels its turn prompts).
 */
/** Another activity is running, or an input accepted as `started` owns the slot before its own activity ("input"). */
export class ActivityBusyError extends Error {
    running;
    requested;
    constructor(running, requested) {
        super(`Another activity is running (${running}); ${requested} was not started.`);
        this.running = running;
        this.requested = requested;
        this.name = "ActivityBusyError";
    }
}
/** The service was closed (park, shutdown): no activity starts any more (S3-R3-03). */
export class ServiceClosedError extends Error {
    requested;
    constructor(requested) {
        super(`The project was closed; ${requested} was not started.`);
        this.requested = requested;
        this.name = "ServiceClosedError";
    }
}
/** The input that asked for this activity was aborted (Esc, /abort, Parar) before it: nothing of it runs. */
export class ActivityAbortedError extends Error {
    requested;
    constructor(requested) {
        super(`The input was stopped; ${requested} was not started.`);
        this.requested = requested;
        this.name = "ActivityAbortedError";
    }
}
export function createActivity(events) {
    let running;
    return {
        current: () => running?.kind,
        signal: () => running?.controller.signal,
        async run(kind, work) {
            if (running)
                throw new ActivityBusyError(running.kind, kind);
            let end = () => undefined;
            const mine = { kind, controller: new AbortController(), ended: new Promise((resolve) => { end = resolve; }) };
            running = mine;
            events.changed(kind, "start");
            try {
                return await work(mine.controller.signal);
            }
            finally {
                end();
                if (running === mine)
                    running = undefined;
                events.changed(kind, "end");
            }
        },
        abort() {
            running?.controller.abort();
        },
        async settled() {
            // A new activity may start as one ends: wait until none runs.
            for (let current = running; current !== undefined; current = running)
                await current.ended;
        },
    };
}
