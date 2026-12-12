import { randomBytes } from "node:crypto";
import type { CustomPlanResult } from "../orchestrator/custom-planner.js";
import type { RoleAssignments, TierPreference } from "../orchestrator/roles.js";
import type { EffortLevel } from "../types.js";
import { APPLIED, type ActionResult } from "./action-result.js";
import { ActivityAbortedError, ActivityBusyError, ServiceClosedError } from "./activity.js";
import { planApplyConsentCard } from "./cards-confirm.js";
import type { OpenedConsent } from "./mode-control.js";
import type { ClientRef, OpenPrompt, PromptScope } from "./prompt-broker.js";
import type { ActivityKind } from "./service-event.js";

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

export type PlanRequest = { readonly kind: "quick" } | { readonly kind: "custom"; readonly text: string };

/** What applying a plan saves (app.json) and puts live. */
export interface PlanChange {
  readonly roleModels: RoleAssignments;
  readonly effort: EffortLevel;
  /** Only a custom plan rewrites the strategy (the quick plan was built from it). */
  readonly tierPreference?: TierPreference;
  readonly autoAdvisor: true;
  readonly autoSubtasks: true;
  /** A plan is one model per role: applying it turns the model team on (spec 2026-12-11). */
  readonly modelTeam: true;
  /** Only when the plan has one: a cap is a safety limit, never cleared as a side effect. */
  readonly budgetUsd?: number;
}

/** The pure apply rule both clients share (the TUI's commands/plan-usage.ts and the web). */
export function planChange(plan: CustomPlanResult, quick: boolean): PlanChange {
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

/** The session's side of /plan-uso (AppController for the TUI, the web project session). */
export interface PlanPort {
  open(): boolean;
  /** Builds the plan (the custom one asks the planner the session's privacy allows: helpers). */
  build(request: PlanRequest, signal: AbortSignal): Promise<CustomPlanResult>;
  /** The plan's coder would spend paid credit (consentFor: paid or unknown-price). */
  paidCoder(plan: CustomPlanResult): boolean;
  /** Saves the change and puts it live (effort, cap, the coder unless the session keeps its model). */
  apply(change: PlanChange): Promise<void>;
}

/**
 * What became of a plan's last web apply: its card is open or its "yes" is running (pending), it ran
 * (applied), it did not and the plan is held again (not-applied), or no such plan (unknown).
 */
export type PlanOutcome = "pending" | "applied" | "not-applied" | "unknown";

export type PlanResult =
  | { readonly status: "planned"; readonly planId: string; readonly plan: CustomPlanResult }
  | { readonly status: "refused"; readonly code: "no-session" | "closed" };

interface HeldPlan {
  readonly plan: CustomPlanResult;
  readonly quick: boolean;
  readonly expiresAt: number;
}

export interface PlanControlDeps {
  readonly port: PlanPort;
  readonly scope: PromptScope;
  readonly open: (request: OpenPrompt) => OpenedConsent;
  readonly run: <T>(work: (signal: AbortSignal) => Promise<T>) => Promise<T>;
  /** What runs now from the caller's side (an activity, or another client's input), or undefined when idle. */
  readonly busy: () => ActivityKind | "input" | undefined;
  readonly clock: () => number;
  readonly changed: () => void;
  readonly failed: (error: unknown) => void;
  /** A confirmed or still open apply that did not run because something else runs (the `info` notice). */
  readonly notApplied: () => void;
}

export interface PlanControl {
  plan(request: PlanRequest): Promise<PlanResult>;
  applyPlan(planId: string, by: ClientRef): Promise<ActionResult>;
  planOutcome(planId: string): PlanOutcome;
}

/** run() did not start the apply (busy, stopped, closed): nothing was applied, which is no failure. */
const refusedToStart = (error: unknown): boolean =>
  error instanceof ActivityBusyError || error instanceof ActivityAbortedError || error instanceof ServiceClosedError;

export function createPlanControl(deps: PlanControlDeps): PlanControl {
  const { port } = deps;
  const held = new Map<string, HeldPlan>();
  /** The last web apply's outcome per plan (kept until the plan's own expiry). */
  const outcomes = new Map<string, { readonly outcome: Exclude<PlanOutcome, "unknown">; readonly expiresAt: number }>();
  const record = (planId: string, outcome: "applied" | "not-applied", expiresAt: number): void => {
    outcomes.set(planId, { outcome, expiresAt });
  };
  /** The apply did not run: the plan is held again (same expiry) and, when something else runs, the clients are told. */
  const putBack = (planId: string, found: HeldPlan, tell: boolean): void => {
    held.set(planId, found);
    record(planId, "not-applied", found.expiresAt);
    if (tell) deps.notApplied();
  };
  /** Takes the plan out (single use); an expired one is dropped too. */
  const take = (planId: string): HeldPlan | undefined => {
    const found = held.get(planId);
    held.delete(planId);
    return found && found.expiresAt >= deps.clock() ? found : undefined;
  };
  const apply = async (change: PlanChange): Promise<ActionResult> => {
    await port.apply(change);
    deps.changed();
    return APPLIED;
  };
  const askConsent = (planId: string, found: HeldPlan): ActionResult => {
    const coder = port.paidCoder(found.plan) ? found.plan.assignments.coder : undefined;
    const card = planApplyConsentCard(found.plan.budgetUsd !== undefined, coder);
    const opened = deps.open({ kind: "confirm/plan-apply", scope: deps.scope, lifetime: "ui", card, binding: { action: APPLY_PLAN_ACTION, target: planId } });
    void opened.resolution.then(async (resolution) => {
      const confirmed = resolution.by === "client" && resolution.value === YES && resolution.binding?.action === APPLY_PLAN_ACTION && resolution.binding.target === planId;
      // No, or the service cancelled the card because an activity started (or it expired, or the service closed).
      if (!confirmed) return putBack(planId, found, resolution.by === "cancel");
      try {
        // Idle-only: run() refuses while something runs (the service also cancels the card when one starts).
        await deps.run(() => apply(planChange(found.plan, found.quick)));
        record(planId, "applied", found.expiresAt);
      } catch (error: unknown) {
        if (refusedToStart(error)) return putBack(planId, found, !(error instanceof ServiceClosedError));
        record(planId, "not-applied", found.expiresAt);
        deps.failed(error);
      }
    });
    return { status: "awaiting-consent", promptId: opened.id };
  };
  return {
    async plan(request) {
      if (!port.open()) return { status: "refused", code: "no-session" };
      const plan = await deps.run((signal) => port.build(request, signal));
      for (const [id, item] of held) if (item.expiresAt < deps.clock()) held.delete(id);
      for (const [id, item] of outcomes) if (item.expiresAt < deps.clock()) outcomes.delete(id);
      const planId = randomBytes(PLAN_ID_BYTES).toString("base64url");
      held.set(planId, { plan, quick: request.kind === "quick", expiresAt: deps.clock() + PLAN_TTL_MS });
      return { status: "planned", planId, plan };
    },
    async applyPlan(planId, by) {
      // Before take(): a refused apply does not use up the single-use plan. The TUI applies from its own input.
      const running = by.kind === "tui" ? undefined : deps.busy();
      if (running !== undefined) throw new ActivityBusyError(running, "plan");
      const found = take(planId);
      if (!found) return { status: "refused", code: "unknown-plan" };
      if (!port.open()) return { status: "refused", code: "no-session" };
      if (by.kind === "tui") return apply(planChange(found.plan, found.quick));
      outcomes.set(planId, { outcome: "pending", expiresAt: found.expiresAt });
      return askConsent(planId, found);
    },
    planOutcome(planId) {
      const known = outcomes.get(planId);
      return known !== undefined && known.expiresAt >= deps.clock() ? known.outcome : "unknown";
    },
  };
}
