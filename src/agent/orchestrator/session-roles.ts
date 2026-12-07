/**
 * The roles and session model a headless `-p` run uses. Roles are chosen the way the app does
 * (AppController.roleAssignments): saved roles first, else the live-model optimizer with the saved
 * preference, budget and effort, else the catalog's own scoring. Without this `-p` in a new folder ran
 * on the freevibe/agent alias, whose window is unknown when a candidate is a router (32k budget).
 */
import type { TargetContext } from "../../gateway/targets.js";
import type { LiveModelInfo } from "../../providers/live-catalog.js";
import type { EffortLevel } from "../types.js";
import type { OllamaModelInfo } from "../gateway/ollama-native.js";
import { assignRolesFromLive } from "./live-scoring.js";
import { autoAssignRoles, type RoleAssignments, type TierPreference } from "./roles.js";

/** The saved app state the role choice reads. */
export interface RoleState {
  readonly roleModels: RoleAssignments;
  readonly tierPreference: TierPreference;
  readonly budgetUsd?: number;
  readonly effort: EffortLevel;
}

export interface RoleInput {
  readonly runtime: TargetContext;
  readonly liveModels: readonly LiveModelInfo[];
  readonly localInfo?: OllamaModelInfo;
  readonly state: RoleState;
}

/** Every role's model: the saved one, else the automatic choice. */
export function headlessRoles(input: RoleInput): RoleAssignments {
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

export interface SessionModelInput extends RoleInput {
  /** --model. */
  readonly flag?: string;
  /** The project's saved model (/model in the app). */
  readonly projectModel: string | undefined;
}

/** Free by live data, else by a `:free` id (the rule the session window uses). */
function knownFree(ref: string, liveModels: readonly LiveModelInfo[]): boolean {
  return liveModels.find((m) => m.ref === ref)?.isFree ?? ref.endsWith(":free");
}

/**
 * --model, the project's model or a saved coder role (the user's own choices, paid or not); else the
 * automatic coder when it is free or a ceiling above $0 is saved; else the free-only coder. Nobody
 * watches a -p run, so it never starts on a paid model the user did not pick (the opt-in rule of the
 * fallback chain, spend.ts paidLinksAllowed). Undefined leaves the session default.
 */
export function headlessSessionModel(input: SessionModelInput): string | undefined {
  const chosen = input.flag ?? input.projectModel ?? input.state.roleModels.coder;
  if (chosen !== undefined) return chosen;
  const auto = headlessRoles(input).coder;
  if (auto !== undefined && (knownFree(auto, input.liveModels) || (input.state.budgetUsd ?? 0) > 0)) return auto;
  const free = headlessRoles({ ...input, state: { ...input.state, budgetUsd: 0 } }).coder;
  return free !== undefined && knownFree(free, input.liveModels) ? free : undefined;
}
