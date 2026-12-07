import { label as safeLabel } from "./views/format.js";
/** Characters of a queued message shown under the status line. */
const PREVIEW_CHARS = 200;
/**
 * Messages typed while a turn runs (type-ahead). They are sent in order as the next inputs, before the
 * input box opens again, and go through the normal input classifier (so `/estado` still runs).
 */
export class TypeAheadQueue {
    #items = [];
    /** Queues a message; a blank one is ignored. */
    push(text) {
        if (text.trim() === "")
            return;
        this.#items = [...this.#items, text];
    }
    /** The oldest queued message as a submit, else whatever `read` (the input box) returns. */
    async next(read) {
        const [first, ...rest] = this.#items;
        if (first === undefined)
            return read();
        this.#items = rest;
        return { kind: "submit", text: first };
    }
    /**
     * After a turn that did not finish (Esc, a denied prompt, an error, a limit), the queued messages are
     * not sent: they are taken out and returned as one draft for the input box, so the user can edit or
     * drop them. Undefined (and the queue untouched) when the turn finished or nothing was queued.
     */
    holdAfter(outcome) {
        const finished = !outcome.aborted && outcome.threw !== true && (outcome.stoppedBy === undefined || outcome.stoppedBy === "done");
        if (finished || this.#items.length === 0)
            return undefined;
        const draft = this.#items.join("\n");
        this.#items = [];
        return draft;
    }
    /** One sanitized row per queued message, for the live region. */
    previews() {
        return this.#items.map((text) => safeLabel(text.replace(/\s+/gu, " "), PREVIEW_CHARS));
    }
}
