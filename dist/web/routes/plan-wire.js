import { AGENT_ROLES } from "../../agent/orchestrator/roles.js";
function roleWire(plan, role, redact) {
    const ref = plan.assignments[role];
    if (ref === undefined)
        return undefined;
    const detail = plan.roleDetails[role];
    const note = plan.roleNotes[role];
    return {
        role, ref, name: detail?.name ?? ref.split("/").at(-1) ?? ref,
        ...(detail ? { score: Math.round(detail.coding), price: detail.priceLabel, free: detail.isFree, projectedUsd: detail.projectedUsd } : {}),
        ...(note !== undefined ? { note: redact(note) } : {}),
    };
}
export function planCardWire(planId, plan, live, redact) {
    const names = new Map(live.map((model) => [model.ref, model.displayName]));
    return {
        planId, source: plan.source, title: redact(plan.title), summary: redact(plan.summary),
        roles: AGENT_ROLES.flatMap((role) => roleWire(plan, role, redact) ?? []),
        effort: plan.effort, ...(plan.budgetUsd !== undefined ? { budgetUsd: plan.budgetUsd } : {}),
        totalUsd: plan.projection.totalUsd, hours: plan.hours, overBudget: plan.overBudget,
        newModels: plan.newModels.map((ref) => ({ ref, name: names.get(ref) ?? ref.split("/").at(-1) ?? ref })),
    };
}
