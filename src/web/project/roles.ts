/**
 * The model roles of a web project (web spec §1.2, the `roleAssignments`/`resolveRole`/`#livePrefs`/
 * `#helperModels` half of AppController): the saved roles first, else the live optimizer, else the catalog
 * defaults. Helpers (advisor, subtasks, the loop's advisors) stay within the session's privacy class
 * (helper-privacy.ts). Pure apart from what the getters read.
 */
import type { EmbeddedGateway } from "../../agent/gateway/embedded.js";
import { gatewayPrivacyInput } from "../../agent/model-privacy.js";
import { advisorCandidates } from "../../agent/orchestrator/fallback-chain.js";
import { assignRolesFromLive, type LiveRolePreferences } from "../../agent/orchestrator/live-scoring.js";
import { autoAssignRoles, resolveRoleModel, type AgentRole, type RoleAssignments } from "../../agent/orchestrator/roles.js";
import { appStartCoder } from "../../agent/orchestrator/session-roles.js";
import { helperModels, type HelperModels } from "../../agent/service/helper-privacy.js";
import type { AppState } from "../../app/app-state.js";
import type { LiveModelInfo } from "../../providers/live-catalog.js";

export interface RoleSources {
  readonly gateway: EmbeddedGateway;
  readonly state: () => AppState;
  readonly liveModels: () => readonly LiveModelInfo[];
  readonly sessionModel: () => string;
}

export interface ProjectRoles {
  readonly prefs: () => LiveRolePreferences;
  readonly assignments: () => RoleAssignments;
  readonly resolve: (role: AgentRole) => string | undefined;
  /** The coder a session starts or switches on by itself: never an automatic paid one without a cap (appStartCoder). */
  readonly startCoder: () => string | undefined;
  readonly helpers: () => HelperModels;
  /** The loop's ordered advisors for `coder` (other vendors first), within the session's privacy class. */
  readonly loopAdvisors: (coder: string) => readonly string[];
}

export function projectRoles(sources: RoleSources): ProjectRoles {
  const { gateway } = sources;
  const prefs = (): LiveRolePreferences => {
    const state = sources.state();
    return { preference: state.tierPreference, ...(state.budgetUsd !== undefined ? { budgetUsd: state.budgetUsd } : {}), wantsCheapPremium: true, efforts: [state.effort] };
  };
  const assignments = (): RoleAssignments => {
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
  const resolve = (role: AgentRole): string | undefined => {
    const state = sources.state();
    if (state.roleModels[role]) return resolveRoleModel(role, state.roleModels, gateway.runtime(), { localInfo: gateway.localInfo(), preference: state.tierPreference });
    return assignments()[role];
  };
  const startCoder = (): string | undefined => {
    const localInfo = gateway.localInfo();
    return appStartCoder({ runtime: gateway.runtime(), liveModels: sources.liveModels(), ...(localInfo ? { localInfo } : {}), state: sources.state(), coder: resolve("coder") });
  };
  const helpers = (): HelperModels => helperModels({
    sessionModel: sources.sessionModel, runtime: () => gateway.runtime(), resolveRole: resolve,
    privacyOf: gatewayPrivacyInput(gateway).privacyOf, localInfo: () => gateway.localInfo(),
  });
  const loopAdvisors = (coder: string): readonly string[] => {
    const candidates = advisorCandidates({ coder, liveModels: sources.liveModels(), advisor: resolve("advisor"), prefs: prefs(), ...gatewayPrivacyInput(gateway) });
    return helpers().advisors(candidates);
  };
  return { prefs, assignments, resolve, startCoder, helpers, loopAdvisors };
}
