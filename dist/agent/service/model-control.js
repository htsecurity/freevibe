import { APPLIED } from "./action-result.js";
import { paidModelCard, unknownPriceCard } from "./cards.js";
import { consentFor } from "./consent.js";
import { paidCardFacts, unknownPriceFacts } from "./model-facts.js";
const ACTIVATE = "activate";
/** The binding action of the model consents (broker.retarget cancels them by it). */
export const SET_MODEL_ACTION = "set-model";
export function createModelControl(deps) {
    const { port } = deps;
    const apply = async (ref, pin) => {
        // §1.5: a consent left open for another model must not switch to it after this choice.
        deps.retarget(ref);
        await port.apply(ref, pin);
        deps.changed();
        return APPLIED;
    };
    const askConsent = (kind, card, ref, pin) => {
        deps.retarget(ref);
        const opened = deps.open({ kind, scope: deps.scope, lifetime: "ui", card, binding: { action: SET_MODEL_ACTION, target: ref } });
        void opened.resolution.then(async (resolution) => {
            // The binding is checked again: only an "activate" for this very model switches.
            const confirmed = resolution.by === "client" && resolution.value === ACTIVATE && resolution.binding?.action === SET_MODEL_ACTION && resolution.binding.target === ref;
            if (!confirmed)
                return;
            try {
                await apply(ref, pin);
            }
            catch (error) {
                deps.failed(error, ref);
            }
        });
        return { status: "awaiting-consent", promptId: opened.id };
    };
    const askConnect = (ref, model, connect) => {
        deps.retarget(ref);
        const card = paidModelCard(paidCardFacts(port.runtime(), model, true));
        const opened = deps.open({ kind: "consent/paid-model", scope: deps.scope, lifetime: "ui", card, binding: { action: SET_MODEL_ACTION, target: ref } });
        void opened.resolution.then((resolution) => {
            const confirmed = resolution.by === "client" && resolution.value === ACTIVATE && resolution.binding?.action === SET_MODEL_ACTION && resolution.binding.target === ref;
            if (confirmed)
                connect(ref, model.providerId);
        });
        return { status: "awaiting-consent", promptId: opened.id };
    };
    const remote = (ref, pin) => {
        const runtime = port.runtime();
        const need = consentFor(ref, port.live(), runtime, port.offers());
        switch (need.kind) {
            case "none": return apply(ref, pin);
            case "paid": return askConsent("consent/paid-model", paidModelCard(paidCardFacts(runtime, need.model, false)), ref, pin);
            case "unknown-price": return askConsent("consent/unknown-price", unknownPriceCard(unknownPriceFacts(need.provider, ref)), ref, pin);
            case "needs-key": return deps.connect ? askConnect(ref, need.model, deps.connect) : { status: "needs-key", provider: need.model.providerId };
            case "refused": return { status: "refused", code: "unknown-model" };
        }
    };
    return {
        async setModel(ref, by, options = {}) {
            if (port.current() === undefined)
                return { status: "refused", code: "no-session" };
            const pin = options.pin ?? true;
            return by.kind === "tui" ? apply(ref, pin) : remote(ref, pin);
        },
        async applyConnected(ref) {
            if (port.current() === undefined)
                return { status: "refused", code: "no-session" };
            return apply(ref, true);
        },
    };
}
