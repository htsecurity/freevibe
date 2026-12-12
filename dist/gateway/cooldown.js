/** Keys: a whole provider ("p:groq") or one model on it ("m:groq/llama-3.3-70b"). */
export function providerKey(provider) {
    return `p:${provider}`;
}
export function modelKey(provider, model) {
    return `m:${provider}/${model}`;
}
/**
 * Remembers which providers/models are benched and until when. State is private to the
 * instance and only changes through `bench`/`clear`, so the router stays easy to reason about.
 */
export class Cooldowns {
    #entries = new Map();
    #clock;
    constructor(clock = Date.now) {
        this.#clock = clock;
    }
    bench(key, ms, reason) {
        if (ms <= 0)
            return;
        const until = this.#clock() + ms;
        const existing = this.#entries.get(key);
        if (existing && existing.until >= until)
            return;
        this.#entries.set(key, { key, until, reason });
    }
    clear(key) {
        this.#entries.delete(key);
    }
    /** Milliseconds left on the longest active bench that covers this provider/model. */
    remaining(provider, model) {
        const now = this.#clock();
        const left = [providerKey(provider), modelKey(provider, model)].map((key) => {
            const entry = this.#entries.get(key);
            return entry ? entry.until - now : 0;
        });
        return Math.max(0, ...left);
    }
    /** The longest active bench that covers this provider/model, with why it was set (the reason a cooldown attempt reports). */
    benched(provider, model) {
        const now = this.#clock();
        const covering = [providerKey(provider), modelKey(provider, model)]
            .map((key) => this.#entries.get(key))
            .filter((entry) => entry !== undefined && entry.until > now)
            .sort((a, b) => b.until - a.until)[0];
        return covering === undefined ? undefined : { ms: covering.until - now, reason: covering.reason };
    }
    active() {
        const now = this.#clock();
        return [...this.#entries.values()].filter((entry) => entry.until > now).map((entry) => ({ ...entry }));
    }
}
