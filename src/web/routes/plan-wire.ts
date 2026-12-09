/**
 * The plan card on the wire (web spec §2.4 PlanCard, §8.6): title and summary (planner text, redacted),
 * the source, each role's model with its score, price and projected spend, the new models, effort, the
 * budget and the projected total. The page builds it with textContent (SC-9).
 */
import type { CustomPlanResult } from "../../agent/orchestrator/custom-planner.js";
import { AGENT_ROLES, type AgentRole } from "../../agent/orchestrator/roles.js";
import type { EffortLevel } from "../../agent/types.js";
import type { LiveModelInfo } from "../../providers/live-catalog.js";
import type { PlanOutcome } from "../../agent/service/plan-control.js";

export interface PlanRoleWire {
  readonly role: AgentRole;
  readonly ref: string;
  readonly name: string;
  readonly score?: number;
  readonly price?: string;
  readonly free?: boolean;
  readonly projectedUsd?: number;
  readonly note?: string;
}

/** `GET /projects/:pid/plan/:planId` (S7-R3-03): what became of the plan's last apply. */
export interface PlanOutcomeWire {
  readonly outcome: PlanOutcome;
}

export interface PlanCardWire {
  readonly planId: string;
  readonly source: CustomPlanResult["source"];
  readonly title: string;
  readonly summary: string;
  readonly roles: readonly PlanRoleWire[];
  readonly effort: EffortLevel;
  readonly budgetUsd?: number;
  readonly totalUsd: number;
  readonly hours: number;
  readonly overBudget: boolean;
  readonly newModels: readonly { readonly ref: string; readonly name: string }[];
}

function roleWire(plan: CustomPlanResult, role: AgentRole, redact: (text: string) => string): PlanRoleWire | undefined {
  const ref = plan.assignments[role];
  if (ref === undefined) return undefined;
  const detail = plan.roleDetails[role];
  const note = plan.roleNotes[role];
  return {
    role, ref, name: detail?.name ?? ref.split("/").at(-1) ?? ref,
    ...(detail ? { score: Math.round(detail.coding), price: detail.priceLabel, free: detail.isFree, projectedUsd: detail.projectedUsd } : {}),
    ...(note !== undefined ? { note: redact(note) } : {}),
  };
}

export function planCardWire(planId: string, plan: CustomPlanResult, live: readonly LiveModelInfo[], redact: (text: string) => string): PlanCardWire {
  const names = new Map(live.map((model) => [model.ref, model.displayName]));
  return {
    planId, source: plan.source, title: redact(plan.title), summary: redact(plan.summary),
    roles: AGENT_ROLES.flatMap((role) => roleWire(plan, role, redact) ?? []),
    effort: plan.effort, ...(plan.budgetUsd !== undefined ? { budgetUsd: plan.budgetUsd } : {}),
    totalUsd: plan.projection.totalUsd, hours: plan.hours, overBudget: plan.overBudget,
    newModels: plan.newModels.map((ref) => ({ ref, name: names.get(ref) ?? ref.split("/").at(-1) ?? ref })),
  };
}
