import { randomBytes } from "node:crypto";
/** A turn finished on its own: queued messages may be sent. */
export function turnFinished(outcome) {
    return !outcome.aborted && outcome.threw !== true && (outcome.stoppedBy === undefined || outcome.stoppedBy === "done");
}
/** `!command` input (the user's own shell command); the input classifier (app/slash.ts) uses this too. */
export function isShellInput(text) {
    return text.trim().startsWith("!");
}
const newItemId = () => randomBytes(16).toString("base64url");
/**
 * Messages typed while a turn runs. They go through the normal input classifier when sent (so `/estado`
 * still runs). The list is replaced, never mutated in place.
 */
export class TypeAheadQueue {
    #items = [];
    /** Queues a message with the tracker's write count at the moment it was typed; a blank one is ignored. */
    push(text, writes = 0) {
        if (text.trim() === "")
            return;
        this.#items = [...this.#items, { text, writes, id: newItemId() }];
    }
    /** The queued messages with their ids, oldest first. */
    entries() {
        return this.#items.map(({ id, text }) => ({ id, text }));
    }
    /** Drops the item with this id; returns its position (0-based), or -1 when none has it. */
    remove(id) {
        const index = this.#items.findIndex((item) => item.id === id);
        if (index >= 0)
            this.#items = this.#items.filter((_item, at) => at !== index);
        return index;
    }
    /** Takes the oldest queued message out, if any. */
    shift() {
        const [first, ...rest] = this.#items;
        if (first === undefined)
            return undefined;
        this.#items = rest;
        return first.text;
    }
    /**
     * The next message to send. A queued `!` that would run on the host after the AI wrote something since
     * it was typed is not sent (F15): the user typed it before those writes, so it does not cover the new
     * code. It and every later message come back as one draft instead.
     */
    take(now) {
        const [first] = this.#items;
        if (first === undefined)
            return undefined;
        if (now.shellOnHost && isShellInput(first.text) && now.writes > first.writes) {
            const draft = this.#items.map((item) => item.text).join("\n");
            this.#items = [];
            return { kind: "held", draft };
        }
        this.#items = this.#items.slice(1);
        return { kind: "item", text: first.text };
    }
    /** The queued messages, oldest first. */
    items() {
        return this.#items.map((item) => item.text);
    }
    /**
     * After a turn that did not finish (Esc, a denied prompt, an error, a limit), the queued messages are
     * not sent: they are taken out and returned as one draft for the input box, so the user can edit or
     * drop them. Undefined (and the queue untouched) when the turn finished or nothing was queued.
     */
    holdAfter(outcome) {
        if (turnFinished(outcome) || this.#items.length === 0)
            return undefined;
        const draft = this.items().join("\n");
        this.#items = [];
        return draft;
    }
}
