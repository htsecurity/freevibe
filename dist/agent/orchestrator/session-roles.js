import { assignRolesFromLive } from "./live-scoring.js";
import { autoAssignRoles } from "./roles.js";
/** Every role's model: the saved one, else the automatic choice. */
export function headlessRoles(input) {
    const { state } = input;
    const catalogRoles = autoAssignRoles(input.runtime, { ...(input.localInfo ? { localInfo: input.localInfo } : {}), preference: state.tierPreference });
    const auto = input.liveModels.length > 0
        ? assignRolesFromLive(input.liveModels, {
            preference: state.tierPreference,
            ...(state.budgetUsd !== undefined ? { budgetUsd: state.budgetUsd } : {}),
            wantsCheapPremium: true,
            efforts: [state.effort],
        }, catalogRoles)
        : catalogRoles;
    return {
        architect: state.roleModels.architect ?? auto.architect,
        coder: state.roleModels.coder ?? auto.coder,
        advisor: state.roleModels.advisor ?? auto.advisor,
        worker: state.roleModels.worker ?? auto.worker,
        reviewer: state.roleModels.reviewer ?? auto.reviewer,
    };
}
/** Free by live data, else by a `:free` id (the rule the session window uses). */
function knownFree(ref, liveModels) {
    return liveModels.find((m) => m.ref === ref)?.isFree ?? ref.endsWith(":free");
}
/**
 * --model, the project's model or a saved coder role (the user's own choices, paid or not); else the
 * automatic coder when it is free or a ceiling above $0 is saved; else the free-only coder. Nobody
 * watches a -p run, so it never starts on a paid model the user did not pick (the opt-in rule of the
 * fallback chain, spend.ts paidLinksAllowed). Undefined leaves the session default.
 */
export function headlessSessionModel(input) {
    const chosen = input.flag ?? input.projectModel ?? input.state.roleModels.coder;
    if (chosen !== undefined)
        return chosen;
    const auto = headlessRoles(input).coder;
    if (auto !== undefined && (knownFree(auto, input.liveModels) || (input.state.budgetUsd ?? 0) > 0))
        return auto;
    const free = headlessRoles({ ...input, state: { ...input.state, budgetUsd: 0 } }).coder;
    return free !== undefined && knownFree(free, input.liveModels) ? free : undefined;
}
