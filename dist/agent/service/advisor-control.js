import { reachableModels } from "../spend.js";
import { consultAdvisor } from "../tools/advisor.js";
import { helperModelFor } from "./helper-privacy.js";
export function createAdvisorControl(deps) {
    const { port } = deps;
    return {
        async ask(question) {
            if (!port.open())
                return { status: "refused", code: "no-session" };
            const model = port.model();
            if (model === undefined)
                return { status: "refused", code: "no-advisor" };
            if (port.reachable?.(model) === false)
                return { status: "refused", code: "paid-advisor" };
            const work = (signal) => port.consult(model, question, signal);
            const result = await (port.activity ? port.activity(work) : deps.run(work));
            if (result.failure === "budget")
                return { status: "refused", code: "budget" };
            if (result.ok)
                return { status: "answered", model: result.model, advice: result.advice };
            return { status: "failed", model: result.model, failure: result.failure ?? "error" };
        },
    };
}
/** The consult both clients run: helper privacy, the meter, and the stats row (only when it answered). */
export function createAdvisorPort(sources) {
    return {
        open: sources.open,
        model: () => helperModelFor(sources.sessionModel(), sources.advisorRole(), sources.runtime(), sources.seams?.() ?? {}),
        reachable: (model) => reachableModels(sources.billing(), sources.sessionModel(), [model]).length > 0,
        async consult(model, question, signal) {
            const onRequestDone = (event) => sources.stats.recordRequestDone(event, "advisor");
            const result = await consultAdvisor({ transport: sources.transport, model, question, signal, billing: sources.billing(), onRequestDone });
            // Counted like an ask_advisor consult; recorded directly, since an `advisor` event would also print a line.
            if (result.ok)
                sources.stats.observeEvent({ type: "advisor", model: result.model, reason: "/advisor", advice: result.advice });
            return result;
        },
        ...(sources.activity ? { activity: sources.activity } : {}),
    };
}
