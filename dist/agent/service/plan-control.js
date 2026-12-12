import { randomBytes } from "node:crypto";
import { APPLIED } from "./action-result.js";
import { ActivityAbortedError, ActivityBusyError, ServiceClosedError } from "./activity.js";
import { planApplyConsentCard } from "./cards-confirm.js";
/**
 * /plan-uso (web spec §1.4 plan/applyPlan, §8.6, P31): a plan is built as the `plan` activity and held here
 * under a 128-bit planId, bound to this service (one project), single use and expiring, so a client can
 * only apply a plan this service built. The in-process TUI confirmed in its own dialog and applies at
 * once; any other client gets `confirm/plan-apply` (with the paid line when the coder becomes paid) and
 * nothing is saved before its "yes". The change never clears an existing cap. Applying is idle-only (§1.5,
 * D21): a client's apply while an activity or another input runs is refused with ActivityBusyError (the
 * plan stays held), a confirm still open when an activity starts is cancelled by the service, and a "yes"
 * that arrives while one runs applies nothing, so a reopen never cuts a running turn's history. The "yes"
 * itself applies as the `plan` activity (S7-R2-01): the slot is taken before the save awaits app.json's
 * lock, so an input that lands meanwhile is queued and starts on the applied session, never inside it.
 * A web apply that does not run (No, its card cancelled because an activity started, or its "yes" refused
 * to start) puts the plan back to apply again, and the last two tell the clients in an `info` notice
 * (S7-R3-03); `planOutcome` says what became of the last apply, for the Plan page.
 */
/** How long a built plan can be applied. */
export const PLAN_TTL_MS = 10 * 60_000;
const PLAN_ID_BYTES = 16;
/** The binding action of `confirm/plan-apply`. */
export const APPLY_PLAN_ACTION = "apply-plan";
const YES = "yes";
/** The pure apply rule both clients share (the TUI's commands/plan-usage.ts and the web). */
export function planChange(plan, quick) {
    return {
        roleModels: plan.assignments,
        effort: plan.effort,
        ...(quick ? {} : { tierPreference: plan.preference }),
        autoAdvisor: true,
        autoSubtasks: true,
        modelTeam: true,
        ...(plan.budgetUsd !== undefined ? { budgetUsd: plan.budgetUsd } : {}),
    };
}
/** run() did not start the apply (busy, stopped, closed): nothing was applied, which is no failure. */
const refusedToStart = (error) => error instanceof ActivityBusyError || error instanceof ActivityAbortedError || error instanceof ServiceClosedError;
export function createPlanControl(deps) {
    const { port } = deps;
    const held = new Map();
    /** The last web apply's outcome per plan (kept until the plan's own expiry). */
    const outcomes = new Map();
    const record = (planId, outcome, expiresAt) => {
        outcomes.set(planId, { outcome, expiresAt });
    };
    /** The apply did not run: the plan is held again (same expiry) and, when something else runs, the clients are told. */
    const putBack = (planId, found, tell) => {
        held.set(planId, found);
        record(planId, "not-applied", found.expiresAt);
        if (tell)
            deps.notApplied();
    };
    /** Takes the plan out (single use); an expired one is dropped too. */
    const take = (planId) => {
        const found = held.get(planId);
        held.delete(planId);
        return found && found.expiresAt >= deps.clock() ? found : undefined;
    };
    const apply = async (change) => {
        await port.apply(change);
        deps.changed();
        return APPLIED;
    };
    const askConsent = (planId, found) => {
        const coder = port.paidCoder(found.plan) ? found.plan.assignments.coder : undefined;
        const card = planApplyConsentCard(found.plan.budgetUsd !== undefined, coder);
        const opened = deps.open({ kind: "confirm/plan-apply", scope: deps.scope, lifetime: "ui", card, binding: { action: APPLY_PLAN_ACTION, target: planId } });
        void opened.resolution.then(async (resolution) => {
            const confirmed = resolution.by === "client" && resolution.value === YES && resolution.binding?.action === APPLY_PLAN_ACTION && resolution.binding.target === planId;
            // No, or the service cancelled the card because an activity started (or it expired, or the service closed).
            if (!confirmed)
                return putBack(planId, found, resolution.by === "cancel");
            try {
                // Idle-only: run() refuses while something runs (the service also cancels the card when one starts).
                await deps.run(() => apply(planChange(found.plan, found.quick)));
                record(planId, "applied", found.expiresAt);
            }
            catch (error) {
                if (refusedToStart(error))
                    return putBack(planId, found, !(error instanceof ServiceClosedError));
                record(planId, "not-applied", found.expiresAt);
                deps.failed(error);
            }
        });
        return { status: "awaiting-consent", promptId: opened.id };
    };
    return {
        async plan(request) {
            if (!port.open())
                return { status: "refused", code: "no-session" };
            const plan = await deps.run((signal) => port.build(request, signal));
            for (const [id, item] of held)
                if (item.expiresAt < deps.clock())
                    held.delete(id);
            for (const [id, item] of outcomes)
                if (item.expiresAt < deps.clock())
                    outcomes.delete(id);
            const planId = randomBytes(PLAN_ID_BYTES).toString("base64url");
            held.set(planId, { plan, quick: request.kind === "quick", expiresAt: deps.clock() + PLAN_TTL_MS });
            return { status: "planned", planId, plan };
        },
        async applyPlan(planId, by) {
            // Before take(): a refused apply does not use up the single-use plan. The TUI applies from its own input.
            const running = by.kind === "tui" ? undefined : deps.busy();
            if (running !== undefined)
                throw new ActivityBusyError(running, "plan");
            const found = take(planId);
            if (!found)
                return { status: "refused", code: "unknown-plan" };
            if (!port.open())
                return { status: "refused", code: "no-session" };
            if (by.kind === "tui")
                return apply(planChange(found.plan, found.quick));
            outcomes.set(planId, { outcome: "pending", expiresAt: found.expiresAt });
            return askConsent(planId, found);
        },
        planOutcome(planId) {
            const known = outcomes.get(planId);
            return known !== undefined && known.expiresAt >= deps.clock() ? known.outcome : "unknown";
        },
    };
}
