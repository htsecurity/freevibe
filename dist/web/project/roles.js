import { gatewayPrivacyInput } from "../../agent/model-privacy.js";
import { advisorCandidates } from "../../agent/orchestrator/fallback-chain.js";
import { assignRolesFromLive } from "../../agent/orchestrator/live-scoring.js";
import { autoAssignRoles, resolveRoleModel } from "../../agent/orchestrator/roles.js";
import { appStartCoder } from "../../agent/orchestrator/session-roles.js";
import { helperModels } from "../../agent/service/helper-privacy.js";
export function projectRoles(sources) {
    const { gateway } = sources;
    const prefs = () => {
        const state = sources.state();
        return { preference: state.tierPreference, ...(state.budgetUsd !== undefined ? { budgetUsd: state.budgetUsd } : {}), wantsCheapPremium: true, efforts: [state.effort] };
    };
    const assignments = () => {
        const state = sources.state();
        const runtime = gateway.runtime();
        const base = autoAssignRoles(runtime, { localInfo: gateway.localInfo(), preference: state.tierPreference });
        const live = sources.liveModels();
        const auto = live.length > 0 ? assignRolesFromLive(live, prefs(), base) : base;
        return {
            architect: state.roleModels.architect ?? auto.architect,
            coder: state.roleModels.coder ?? auto.coder,
            advisor: state.roleModels.advisor ?? auto.advisor,
            worker: state.roleModels.worker ?? auto.worker,
            reviewer: state.roleModels.reviewer ?? auto.reviewer,
        };
    };
    const resolve = (role) => {
        const state = sources.state();
        if (state.roleModels[role])
            return resolveRoleModel(role, state.roleModels, gateway.runtime(), { localInfo: gateway.localInfo(), preference: state.tierPreference });
        return assignments()[role];
    };
    const startCoder = () => {
        const localInfo = gateway.localInfo();
        return appStartCoder({ runtime: gateway.runtime(), liveModels: sources.liveModels(), ...(localInfo ? { localInfo } : {}), state: sources.state(), coder: resolve("coder") });
    };
    const helpers = () => helperModels({
        sessionModel: sources.sessionModel, runtime: () => gateway.runtime(), resolveRole: resolve,
        privacyOf: gatewayPrivacyInput(gateway).privacyOf, localInfo: () => gateway.localInfo(),
    });
    const loopAdvisors = (coder) => {
        const candidates = advisorCandidates({ coder, liveModels: sources.liveModels(), advisor: resolve("advisor"), prefs: prefs(), ...gatewayPrivacyInput(gateway) });
        return helpers().advisors(candidates);
    };
    return { prefs, assignments, resolve, startCoder, helpers, loopAdvisors };
}
