import { AsyncLocalStorage } from "node:async_hooks";
import { ActivityAbortedError } from "./activity.js";
import { same } from "./card-spec.js";
import { TypeAheadQueue } from "./type-ahead.js";
export function createInputQueue(deps) {
    const queue = new TypeAheadQueue();
    /** Who queued each waiting item: the item runs as theirs. */
    let senders = [];
    let draining;
    let closed = false;
    /** idle() callers waiting while items sit behind an activity; woken when a drain starts or the queue empties. */
    let waiters = [];
    let running;
    /** The async context of the dispatcher that runs now: its own calls carry its token. */
    const owner = new AsyncLocalStorage();
    const notify = () => {
        const woken = waiters;
        waiters = [];
        for (const wakeUp of woken)
            wakeUp();
    };
    const showQueue = () => deps.emit({ type: "queue", items: queue.entries() });
    const hold = (draft, reason) => {
        senders = [];
        showQueue();
        deps.emit({ type: "held-draft", text: draft, reason });
        notify();
    };
    const runOne = async (text, by) => {
        const token = Symbol("input");
        running = { token, aborted: false };
        try {
            await owner.run(token, () => deps.dispatch(text, by));
        }
        catch (error) {
            // The dispatcher reports its own failures; one that escapes still must not stop the queue unseen.
            // A refusal after abort() is no failure: the user stopped it and the queue was held.
            if (!(error instanceof ActivityAbortedError)) {
                deps.emit({ type: "info", tone: "error", text: same(error instanceof Error ? error.message : String(error)) });
            }
        }
        finally {
            running = undefined;
            deps.released?.();
        }
    };
    /** The next item to run; none while another activity runs (wake() resumes the drain when it ends). */
    const next = () => {
        if (closed || deps.busy())
            return undefined;
        const taken = queue.take(deps.drainFacts());
        const [by, ...rest] = senders;
        if (taken === undefined || by === undefined)
            return undefined;
        if (taken.kind === "held") {
            hold(taken.draft, "shell-after-write");
            return undefined;
        }
        senders = rest;
        showQueue();
        return { text: taken.text, by };
    };
    const drain = async (first) => {
        try {
            for (let item = first; item !== undefined; item = next())
                await runOne(item.text, item.by);
        }
        finally {
            draining = undefined;
            notify();
        }
    };
    const startDrain = (first) => {
        draining = drain(first);
        notify();
    };
    /** Starts draining what waits, when no input drains and no activity runs. */
    const pump = () => {
        if (draining || closed)
            return;
        const first = next();
        if (first)
            startDrain(first);
    };
    const settled = () => closed || queue.items().length === 0;
    const idle = async () => {
        for (;;) {
            if (draining) {
                await draining;
                continue;
            }
            if (settled())
                return;
            await new Promise((resolve) => { waiters = [...waiters, resolve]; });
        }
    };
    return {
        input(text, by) {
            if (closed)
                return { status: "refused", code: "closed" };
            if (text.trim() === "")
                return { status: "refused", code: "empty" };
            if (!draining && !deps.busy() && queue.items().length === 0) {
                startDrain({ text, by });
                return { status: "started" };
            }
            queue.push(text, deps.drainFacts().writes);
            senders = [...senders, by];
            const position = queue.items().length;
            showQueue();
            // Nothing drains and nothing runs: the oldest waiting item starts now, so none is left stranded.
            pump();
            return { status: "queued", position };
        },
        endTurn(outcome) {
            const draft = queue.holdAfter(outcome);
            if (draft !== undefined)
                hold(draft, "unfinished");
        },
        idle,
        async drainQueued() {
            pump();
            await idle();
        },
        wake: pump,
        queued: () => queue.items(),
        queuedItems: () => queue.entries(),
        queuedSender: id => senders[queue.entries().findIndex(item => item.id === id)],
        remove(id) {
            const index = queue.remove(id);
            if (index < 0)
                return false;
            senders = senders.filter((_sender, at) => at !== index);
            showQueue();
            notify();
            return true;
        },
        slot() {
            if (running === undefined)
                return "free";
            if (owner.getStore() !== running.token)
                return "other";
            return running.aborted ? "own-aborted" : "own";
        },
        abortRunning() {
            if (running !== undefined)
                running = { ...running, aborted: true };
        },
        close() {
            closed = true;
            queue.holdAfter({ aborted: true });
            senders = [];
            notify();
        },
    };
}
