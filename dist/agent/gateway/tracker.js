import { safeLabel } from "../../lib/sanitize.js";
/**
 * The tracker (spec §2.2 job 1). It numbers the upstream attempts of one app request and tells the
 * UI about them ("esperando a kilo › kilo-auto/free", "↪ gemini: límite (429) → probando groq").
 *
 * The app sends one request at a time (§2.1 single-flight), so attempts belong to the current app
 * request without any header. Nothing upstream says when a new app request starts, so whoever sends
 * it calls `beginRequest()` first. The in-flight target is kept after its headers arrive, because
 * the stall guard (§6.4) benches the target whose stream went quiet.
 */
/** Longest provider or model label in an event. */
const LABEL_MAX = 120;
export class UpstreamTracker {
    #listeners = new Set();
    #log;
    #attempts = 0;
    #current;
    /** `log` receives listener failures (a broken listener never breaks a request). */
    constructor(log) {
        this.#log = log;
    }
    /** Adds a listener; the returned function removes it. */
    subscribe(listener) {
        this.#listeners.add(listener);
        return () => {
            this.#listeners.delete(listener);
        };
    }
    /** A new app request: attempts count from 1 again and nothing is in flight. */
    beginRequest() {
        this.#attempts = 0;
        this.#current = undefined;
    }
    /** The target of the latest attempt of the current app request. */
    current() {
        return this.#current;
    }
    start(provider, model) {
        this.#attempts += 1;
        this.#current = { provider: label(provider), model: label(model) };
        this.#emit({ type: "attempt", n: this.#attempts, ...this.#current });
    }
    /** The provider's HTTP status. A request that got no response emits nothing (no status is invented). */
    result(provider, model, status) {
        this.#emit({ type: "upstream", provider: label(provider), model: label(model), status });
    }
    /** `served` must already be a validated served-model label (tap.ts). */
    served(provider, model, served) {
        this.#emit({ type: "served-model", provider: label(provider), model: label(model), served });
    }
    #emit(event) {
        for (const listener of this.#listeners) {
            try {
                listener(event);
            }
            catch (error) {
                this.#log?.(`upstream listener failed: ${error instanceof Error ? safeLabel(error.message, LABEL_MAX) : "unknown error"}`);
            }
        }
    }
}
function label(text) {
    return safeLabel(text, LABEL_MAX);
}
