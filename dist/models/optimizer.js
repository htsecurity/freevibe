import { AGENT_ROLES } from "../agent/orchestrator/roles.js";
import { roleRequestCostUsd, roleRequests } from "../agent/orchestrator/pricing.js";
/** How much each role's quality matters to the outcome of a coding session. */
const ROLE_WEIGHT = {
    architect: 0.22,
    coder: 0.4,
    reviewer: 0.14,
    advisor: 0.12,
    worker: 0.12,
};
/** Quality points one dollar must buy, per mode. */
const POINTS_PER_USD = {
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
const blended = (c) => (c.profile.inputPer1M * 3 + c.profile.outputPer1M) / 4;
const sure = (score, confidence) => score - (1 - confidence) * UNCERTAINTY_PENALTY;
function inPool(c, role, mode) {
    if (!c.eligible)
        return false;
    if (mode === "free-only" && !c.profile.isFree)
        return false;
    if (role !== "advisor" && !c.tools)
        return false;
    if (role === "advisor" || role === "worker") {
        if (!c.profile.isFree && blended(c) > FAST_ROLE_MAX_BLENDED_USD)
            return false;
    }
    return true;
}
function roleQuality(c, role) {
    return baseRoleQuality(c, role) + (c.keyed ? KEYED_BONUS : 0);
}
function baseRoleQuality(c, role) {
    const heavy = c.paramsB !== undefined && c.paramsB >= HEAVY_PARAMS_B;
    switch (role) {
        case "architect": return sure(c.general, c.confidence) + (c.reasoning ? 1.5 : 0);
        case "coder": return sure(c.coding, c.confidence);
        case "reviewer": return sure(c.general, c.confidence);
        case "advisor": return sure(c.general, c.confidence) - (heavy ? 6 : 0);
        case "worker": return sure(c.coding, c.confidence) - (heavy ? 4 : 0);
    }
}
/** Keeps candidates no other candidate beats on both quality and cost, best first. */
function frontier(options) {
    const sorted = [...options].sort((a, b) => b.quality - a.quality || a.cost - b.cost);
    const kept = [];
    let cheapestSoFar = Number.POSITIVE_INFINITY;
    for (const o of sorted) {
        if (o.cost < cheapestSoFar - 1e-9) {
            kept.push(o);
            cheapestSoFar = o.cost;
        }
    }
    return kept;
}
function optionsFor(role, input, effort) {
    const reqs = roleRequests(role, input.hours);
    const all = input.candidates
        .filter((c) => inPool(c, role, input.mode))
        .map((c) => ({ c, quality: roleQuality(c, role), cost: roleRequestCostUsd(c.profile, role, effort) * reqs }));
    const front = frontier(all);
    const top = front.slice(0, TOP_PER_ROLE);
    const cheapest = front.at(-1);
    return cheapest && !top.includes(cheapest) ? [...top, cheapest] : top;
}
function searchTeams(perRole, mode, cap) {
    let best;
    const ppu = POINTS_PER_USD[mode];
    const coderIndex = AGENT_ROLES.indexOf("coder");
    const chosen = [];
    const visit = (depth, cost, quality) => {
        if (cap !== undefined && cost > cap)
            return;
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
            visit(depth + 1, cost + option.cost, quality + ROLE_WEIGHT[AGENT_ROLES[depth]] * option.quality);
            chosen.pop();
        }
    };
    visit(0, 0, 0);
    return best;
}
/** Picks the team; undefined when some role has no usable candidate at all. */
export function optimizeTeam(input) {
    const cap = input.budgetUsd !== undefined && input.mode !== "free-only" ? input.budgetUsd * BUDGET_SAFETY : undefined;
    let winner;
    for (const effort of input.efforts.length > 0 ? input.efforts : ["medium"]) {
        const perRole = AGENT_ROLES.map((role) => optionsFor(role, input, effort));
        if (perRole.some((options) => options.length === 0))
            return undefined;
        const inBudget = searchTeams(perRole, input.mode, cap);
        // Nothing fits: fall back to the cheapest option of every role and say so.
        const best = inBudget ?? searchTeams(perRole.map((options) => [...options].sort((a, b) => a.cost - b.cost).slice(0, 1)), input.mode, undefined);
        if (!best)
            continue;
        const over = inBudget === undefined;
        // The first effort is the user's; a lower one wins only when it buys a clearly better team.
        const better = !winner
            || (winner.over && !over)
            || (winner.over && over && best.cost < winner.best.cost)
            || (!winner.over && !over && best.quality - winner.best.quality >= LOWER_EFFORT_MIN_GAIN);
        if (better)
            winner = { best, effort, over };
    }
    if (!winner)
        return undefined;
    const picks = {};
    const assignments = {};
    winner.best.picks.forEach((option, i) => {
        const role = AGENT_ROLES[i];
        picks[role] = { ref: option.c.ref, quality: Number(option.quality.toFixed(1)), costUsd: Number(option.cost.toFixed(2)) };
        assignments[role] = option.c.ref;
    });
    return {
        assignments: assignments,
        picks,
        effort: winner.effort,
        totalUsd: Number(winner.best.cost.toFixed(2)),
        overBudget: winner.over,
    };
}
