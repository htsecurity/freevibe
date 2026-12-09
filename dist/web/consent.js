import { createPromptBroker } from "../agent/service/prompt-broker.js";
import { PlaneError } from "./pipeline.js";
/** A confirmed action that failed: the answer says so (500) instead of "closed", with no error text. */
const ACTION_FAILED = { es: "No se ha podido hacer. Mira el registro de freevibe.", en: "It could not be done. See freevibe's log." };
export function createConsentDesk(options = {}) {
    const broker = createPromptBroker({
        ...(options.clock ? { clock: options.clock } : {}),
        ...(options.onOpen ? { onOpen: options.onOpen } : {}),
        ...(options.emit ? { emit: options.emit } : {}),
    });
    /** Resolves with the bound action's failure, if it ran and failed. */
    let pending = new Map();
    function settle(id, done) {
        pending = new Map([...pending, [id, done]]);
        void done.finally(() => {
            pending = new Map([...pending].filter(([key]) => key !== id));
        });
    }
    return {
        broker,
        ask(request, action) {
            const { prompt, result } = broker.open({ kind: request.kind, scope: { kind: "hub" }, lifetime: "ui", card: request.card, binding: request.binding });
            const done = result.then(async (resolution) => {
                if (resolution.by !== "client" || resolution.value !== request.confirmValue)
                    return undefined;
                try {
                    await action();
                    return undefined;
                }
                catch (error) {
                    options.onActionError?.(error);
                    return { failed: error };
                }
            });
            settle(prompt.id, done);
            return prompt;
        },
        async answer(id, answer, by) {
            const done = pending.get(id);
            const result = broker.answer(id, answer, by);
            const outcome = result.ok && done !== undefined ? await done : undefined;
            if (outcome !== undefined)
                throw outcome.failed instanceof PlaneError ? outcome.failed : new PlaneError(500, "internal", ACTION_FAILED);
            return result;
        },
        close: () => broker.close(),
    };
}
