import { AGENT_ROLES, type AgentRole, type RoleAssignments } from "../agent/orchestrator/roles.js";
import { roleRequestCostUsd, roleRequests, type ModelCostProfile } from "../agent/orchestrator/pricing.js";
import type { EffortLevel } from "../agent/types.js";

/**
 * Chooses one model per agent role so the team's expected quality is as high as possible for the
 * money the user wants to spend. The session cost is a sum of per-role costs and the quality a
 * weighted sum of per-role quality, so every combination of the best few candidates per role is
 * scored exactly (a small multiple-choice knapsack) instead of downgrading greedily.
 */

export interface PlanCandidate {
  readonly ref: string;
  readonly vendor: string;
  readonly profile: Pick<ModelCostProfile, "inputPer1M" | "outputPer1M" | "isFree" | "cacheReadPer1M">;
  readonly tools: boolean;
  readonly general: number;
  readonly coding: number;
  readonly confidence: number;
  readonly reasoning: boolean;
  readonly paramsB?: number;
  /** False for aliases, routers with variable prices, expiring and superseded models. */
  readonly eligible: boolean;
  /** Reached with the user's own key (own rate limits) rather than an anonymous shared pool. */
  readonly keyed?: boolean;
}

/**
 * - `free-only`: never a paid model.
 * - `best`: quality first; money only breaks near-ties.
 * - `balanced`: a point of quality must be worth its price.
 * - `value`: cheap first ("modelos baratos").
 */
export type PlanMode = "free-only" | "best" | "balanced" | "value";

export interface OptimizeInput {
  readonly candidates: readonly PlanCandidate[];
  readonly hours: number;
  readonly efforts: readonly EffortLevel[];
  readonly mode: PlanMode;
  readonly budgetUsd?: number;
}

export interface RolePick {
  readonly ref: string;
  readonly quality: number;
  readonly costUsd: number;
}

export interface OptimizeResult {
  readonly assignments: RoleAssignments;
  readonly picks: Readonly<Partial<Record<AgentRole, RolePick>>>;
  readonly effort: EffortLevel;
  readonly totalUsd: number;
  /** True when even the cheapest team exceeds the budget. */
  readonly overBudget: boolean;
}

/** How much each role's quality matters to the outcome of a coding session. */
const ROLE_WEIGHT: Readonly<Record<AgentRole, number>> = {
  architect: 0.22,
  coder: 0.4,
  reviewer: 0.14,
  advisor: 0.12,
  worker: 0.12,
};

/** Quality points one dollar must buy, per mode. */
const POINTS_PER_USD: Readonly<Record<PlanMode, number>> = {
  "free-only": 0,
  best: 0.08,
  balanced: 1.0,
  value: 1.5,
};

/** A projection is an estimate: keep this share of the budget in reserve. */
const BUDGET_SAFETY = 0.9;
/** An unmeasured model loses up to this many points (confidence 0 → full penalty). */
const UNCERTAINTY_PENALTY = 15;
/** Advisor and worker run often and must answer fast: a blended price above this marks a large model. */
const FAST_ROLE_MAX_BLENDED_USD = 1;
/** Free models this large are slow for quick roles. */
const HEAVY_PARAMS_B = 200;
const SAME_MODEL_PENALTY = 1.5;
/** Same model through the user's own key beats an anonymous shared pool. */
const KEYED_BONUS = 0.3;
const TOP_PER_ROLE = 8;

/** Weighted quality points a lower effort level must add to the team to replace the user's effort. */
const LOWER_EFFORT_MIN_GAIN = 2;

const blended = (c: PlanCandidate): number => (c.profile.inputPer1M * 3 + c.profile.outputPer1M) / 4;
const sure = (score: number, confidence: number): number => score - (1 - confidence) * UNCERTAINTY_PENALTY;

function inPool(c: PlanCandidate, role: AgentRole, mode: PlanMode): boolean {
  if (!c.eligible) return false;
  if (mode === "free-only" && !c.profile.isFree) return false;
  if (role !== "advisor" && !c.tools) return false;
  if (role === "advisor" || role === "worker") {
    if (!c.profile.isFree && blended(c) > FAST_ROLE_MAX_BLENDED_USD) return false;
  }
  return true;
}

function roleQuality(c: PlanCandidate, role: AgentRole): number {
  return baseRoleQuality(c, role) + (c.keyed ? KEYED_BONUS : 0);
}

function baseRoleQuality(c: PlanCandidate, role: AgentRole): number {
  const heavy = c.paramsB !== undefined && c.paramsB >= HEAVY_PARAMS_B;
  switch (role) {
    case "architect": return sure(c.general, c.confidence) + (c.reasoning ? 1.5 : 0);
    case "coder": return sure(c.coding, c.confidence);
    case "reviewer": return sure(c.general, c.confidence);
    case "advisor": return sure(c.general, c.confidence) - (heavy ? 6 : 0);
    case "worker": return sure(c.coding, c.confidence) - (heavy ? 4 : 0);
  }
}

interface Option {
  readonly c: PlanCandidate;
  readonly quality: number;
  readonly cost: number;
}

/** Keeps candidates no other candidate beats on both quality and cost, best first. */
function frontier(options: readonly Option[]): Option[] {
  const sorted = [...options].sort((a, b) => b.quality - a.quality || a.cost - b.cost);
  const kept: Option[] = [];
  let cheapestSoFar = Number.POSITIVE_INFINITY;
  for (const o of sorted) {
    if (o.cost < cheapestSoFar - 1e-9) {
      kept.push(o);
      cheapestSoFar = o.cost;
    }
  }
  return kept;
}

function optionsFor(role: AgentRole, input: OptimizeInput, effort: EffortLevel): Option[] {
  const reqs = roleRequests(role, input.hours);
  const all = input.candidates
    .filter((c) => inPool(c, role, input.mode))
    .map((c) => ({ c, quality: roleQuality(c, role), cost: roleRequestCostUsd(c.profile, role, effort) * reqs }));
  const front = frontier(all);
  const top = front.slice(0, TOP_PER_ROLE);
  const cheapest = front.at(-1);
  return cheapest && !top.includes(cheapest) ? [...top, cheapest] : top;
}

interface Best {
  readonly picks: readonly Option[];
  readonly cost: number;
  /** Weighted team quality, money aside. */
  readonly quality: number;
  readonly score: number;
}

function searchTeams(perRole: readonly (readonly Option[])[], mode: PlanMode, cap: number | undefined): Best | undefined {
  let best: Best | undefined;
  const ppu = POINTS_PER_USD[mode];
  const coderIndex = AGENT_ROLES.indexOf("coder");
  const chosen: Option[] = [];
  const visit = (depth: number, cost: number, quality: number): void => {
    if (cap !== undefined && cost > cap) return;
    if (depth === perRole.length) {
      const coder = chosen[coderIndex]?.c.ref;
      const repeats = chosen.filter((o, i) => i !== coderIndex && (AGENT_ROLES[i] === "advisor" || AGENT_ROLES[i] === "reviewer") && o.c.ref === coder).length;
      const score = quality - repeats * SAME_MODEL_PENALTY - ppu * cost;
      if (!best || score > best.score + 1e-9 || (Math.abs(score - best.score) <= 1e-9 && cost < best.cost)) {
        best = { picks: [...chosen], cost, quality, score };
      }
      return;
    }
    for (const option of perRole[depth] ?? []) {
      chosen.push(option);
      visit(depth + 1, cost + option.cost, quality + ROLE_WEIGHT[AGENT_ROLES[depth] as AgentRole] * option.quality);
      chosen.pop();
    }
  };
  visit(0, 0, 0);
  return best;
}

/** Picks the team; undefined when some role has no usable candidate at all. */
export function optimizeTeam(input: OptimizeInput): OptimizeResult | undefined {
  const cap = input.budgetUsd !== undefined && input.mode !== "free-only" ? input.budgetUsd * BUDGET_SAFETY : undefined;
  let winner: { readonly best: Best; readonly effort: EffortLevel; readonly over: boolean } | undefined;
  for (const effort of input.efforts.length > 0 ? input.efforts : (["medium"] as const)) {
    const perRole = AGENT_ROLES.map((role) => optionsFor(role, input, effort));
    if (perRole.some((options) => options.length === 0)) return undefined;
    const inBudget = searchTeams(perRole, input.mode, cap);
    // Nothing fits: fall back to the cheapest option of every role and say so.
    const best = inBudget ?? searchTeams(perRole.map((options) => [...options].sort((a, b) => a.cost - b.cost).slice(0, 1)), input.mode, undefined);
    if (!best) continue;
    const over = inBudget === undefined;
    // The first effort is the user's; a lower one wins only when it buys a clearly better team.
    const better = !winner
      || (winner.over && !over)
      || (winner.over && over && best.cost < winner.best.cost)
      || (!winner.over && !over && best.quality - winner.best.quality >= LOWER_EFFORT_MIN_GAIN);
    if (better) winner = { best, effort, over };
  }
  if (!winner) return undefined;
  const picks: Partial<Record<AgentRole, RolePick>> = {};
  const assignments: Record<string, string> = {};
  winner.best.picks.forEach((option, i) => {
    const role = AGENT_ROLES[i] as AgentRole;
    picks[role] = { ref: option.c.ref, quality: Number(option.quality.toFixed(1)), costUsd: Number(option.cost.toFixed(2)) };
    assignments[role] = option.c.ref;
  });
  return {
    assignments: assignments as RoleAssignments,
    picks,
    effort: winner.effort,
    totalUsd: Number(winner.best.cost.toFixed(2)),
    overBudget: winner.over,
  };
}
