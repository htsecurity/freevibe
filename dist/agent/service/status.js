import { entryChars, estimateTokens } from "../context.js";
import { refPrivacy } from "../model-privacy.js";
/**
 * Live facts (display name, price, context) of a model: by `provider/model` ref, else by the bare
 * model id. Unknown models get none, so no price is ever invented (a guessed one carries `~`).
 */
export function factsFor(live, provider, model) {
    const ref = provider !== undefined ? `${provider}/${model}` : model;
    const found = live.find((item) => item.ref === ref)
        ?? live.find((item) => item.modelId === model && (provider === undefined || item.providerId === provider));
    if (!found)
        return undefined;
    return {
        name: found.displayName, isFree: found.isFree, inputPer1M: found.inputPer1M, outputPer1M: found.outputPer1M,
        ...(found.priceGuessed ? { priceGuessed: true } : {}),
        ...(found.contextLength !== undefined ? { contextLength: found.contextLength } : {}),
    };
}
/** The last answer came from this machine; before any answer, the session model itself is local (its own id). */
export function runsLocally(last, sessionModel, runtime) {
    if (last)
        return last.privacy === "local";
    return refPrivacy(sessionModel, runtime) === "local";
}
/**
 * The window the context meter fills. A model on this machine runs with the local num_ctx, so it never
 * uses the catalog's context (a market match of the same id); until num_ctx is read the meter shows only
 * the estimate. Other models use the window the loop prunes against (the session model's, capped at
 * 200k free / 128k paid), else the catalog's context, else the local window.
 */
export function contextLimit(input, facts) {
    if (runsLocally(input.last, input.sessionModel, input.runtime))
        return input.localWindow;
    const target = { model: input.sessionModel, ...(input.last ? { lastProvider: input.last.origin.provider } : {}) };
    return input.sessionWindow(target) ?? facts?.contextLength ?? factsFor(input.liveModels, undefined, input.sessionModel)?.contextLength ?? input.localWindow;
}
/** The run's own fields, copied as given (absent ones stay absent). */
function runFacts(input) {
    return {
        turnRequests: input.turnRequests, meters: input.meters, mode: input.mode, chatOnly: input.chatOnly, running: input.running,
        ...(input.sandbox !== undefined ? { sandbox: input.sandbox } : {}),
        ...(input.effort !== undefined ? { effort: input.effort } : {}),
        ...(input.sessionCostUsd !== undefined ? { sessionCostUsd: input.sessionCostUsd } : {}),
        ...(input.budgetUsd !== undefined ? { budgetUsd: input.budgetUsd } : {}),
        ...(input.notice !== undefined ? { notice: input.notice } : {}),
        ...(input.stoppedBy !== undefined ? { stoppedBy: input.stoppedBy } : {}),
    };
}
/** The snapshot a client renders: the TUI footer's inputs, computed once for both clients. */
export function buildStatusSnapshot(input) {
    const { sessionModel, last, liveModels, history } = input;
    const facts = last
        ? factsFor(liveModels, last.origin.provider, last.origin.served ?? last.origin.model)
        : factsFor(liveModels, undefined, sessionModel);
    const limit = contextLimit(input, facts);
    const estimate = estimateTokens(history.reduce((sum, entry) => sum + entryChars(entry), 0));
    return {
        ...(last ? { last } : {}),
        model: sessionModel,
        ...(facts ? { facts } : {}),
        context: { estimate, ...(limit !== undefined ? { limit } : {}) },
        ...runFacts(input),
    };
}
