import { CONFIRM_COPY } from "../../agent/service/copy.js";
import { buildCustomPlan, type CustomPlanResult } from "../../agent/orchestrator/custom-planner.js";
import { MODEL_TEAM_COPY, teamOn } from "../../agent/orchestrator/model-team.js";
import { quickPlanPrompt } from "../../agent/service/plan-build.js";
import { planChange } from "../../agent/service/plan-control.js";
import { getLang } from "../../lib/lang.js";
import { freevibePaths } from "../../lib/paths.js";
import { EMPTY_SAFE, ui } from "../../lib/safe-text.js";
import type { Screen } from "../../tui/screen.js";
import { updateAppState, type AppState } from "../app-state.js";
import type { AppController } from "../controller.js";
import { planCardLines } from "../views/plan-card.js";
import { confirm, select, type DialogApp } from "./dialogs.js";

/** The part of the app /plan-uso uses, so tests can drive it with fakes. */
export type PlanUsageApp = DialogApp & Pick<AppController, "commit" | "view" | "chooseModel" | "setEffort" | "setBudget" | "activity" | "open" | "writer" | "liveModels" | "plannerModel"> & {
  state: AppState;
  readonly screen: Pick<Screen, "choose" | "readLine">;
  readonly gateway: Pick<AppController["gateway"], "runtime" | "localInfo" | "transport">;
  readonly session: Pick<AppController["session"], "history">;
};

async function save(app: PlanUsageApp, change: Partial<AppState>): Promise<void> {
  app.state = await updateAppState((state) => ({ ...state, ...change }));
}

export { quickPlanPrompt } from "../../agent/service/plan-build.js";

/**
 * Roles, effort and (when the plan has one) the budget cap go live in the session. A plan without a
 * budget keeps the cap the user already set: a cap is a safety limit, never cleared as a side effect.
 * The quick plan was built from the saved strategy, so it never rewrites it (a small cap would read
 * as another strategy to the prompt parser). A plan is a team (planChange turns it on): when the team
 * was off, the session reopens after the coder is chosen, so the fallback chain and the helpers come with
 * it (the same rule as AppController's #applyPlanChange, which the service's apply uses).
 */
async function applyPlan(app: PlanUsageApp, plan: CustomPlanResult, quick: boolean): Promise<void> {
  const wasOff = !teamOn(app.state);
  // The shared rule (plan-control.ts): a plan without a budget has no budgetUsd, so the saved cap stays.
  await save(app, planChange(plan, quick));
  await app.setEffort(plan.effort);
  if (plan.budgetUsd !== undefined) await app.setBudget(plan.budgetUsd);
  if (plan.assignments.coder) await app.chooseModel(plan.assignments.coder);
  // Choosing the coder does not reopen; the team's fallback chain and helpers come with a reopen.
  if (!plan.assignments.coder || wasOff) await app.open(app.session.history(), app.writer, true);
  app.commit(plan.budgetUsd !== undefined
    ? ui({ en: "✓ Plan applied (roles, effort and budget active).", es: "✓ Plan aplicado (roles, esfuerzo y presupuesto activos)." })
    : ui({ en: "✓ Plan applied (roles and effort active).", es: "✓ Plan aplicado (roles y esfuerzo activos)." }));
  if (wasOff) app.commit(ui(MODEL_TEAM_COPY.planOn));
}

/** The planner picker: undefined when cancelled, `{}` for the quick plan, `{ prompt }` for a custom one. */
async function askPlanRequest(app: PlanUsageApp): Promise<{ readonly prompt?: string } | undefined> {
  const mode = await select<"custom" | "quick">(app, ui({ en: "AI Usage & Budget Planner", es: "Planificador de uso y presupuesto IA" }), [
    {
      label: ui({ en: "Custom plan (describe your goal, style & budget)", es: "Plan personalizado (dime tu objetivo, estilo y presupuesto)" }),
      value: "custom",
      detail: ui({ en: 'e.g. "code all afternoon with best quality and spend under $20"', es: 'ej. "programar toda la tarde con máxima calidad y gastar menos de 20$"' }),
    },
    {
      label: ui({ en: "Instant auto-optimized plan for connected APIs", es: "Plan rápido automático con mis APIs conectadas" }),
      value: "quick",
      detail: ui({ en: "Immediate role split with zero wait", es: "Reparto inmediato de roles sin espera" }),
    },
  ]);
  if (mode !== "custom") return mode === "quick" ? {} : undefined;
  const asked = (await app.screen.readLine(ui({
    en: "Describe your session, style & budget (e.g. code all afternoon, best quality, < $20):",
    es: "Describe tu sesión, estilo y presupuesto (ej. programar toda la tarde, máxima calidad, < 20$):",
  })))?.trim();
  return asked ? { prompt: asked } : undefined;
}

/** /plan-uso (alias /plan): a team of live models for the user's goal and budget, applied on confirmation. */
export async function usagePlanCommand(app: PlanUsageApp, arg: string): Promise<void> {
  const runtime = app.gateway.runtime();
  const ctx = app.view();
  const trimmed = arg.trim();
  const request = trimmed ? { prompt: trimmed } : await askPlanRequest(app);
  if (!request) return;
  const customPrompt = request.prompt;

  const quick = customPrompt === undefined;
  const prompt = customPrompt ?? quickPlanPrompt(app.state.tierPreference, app.state.budgetUsd);
  const liveModels = app.liveModels.length > 0 ? app.liveModels : undefined;
  const plan = await app.activity((signal) => buildCustomPlan(runtime, {
    prompt,
    lang: getLang(),
    localInfo: app.gateway.localInfo(),
    // The quick plan promises no wait: the data optimizer alone, no planner model call.
    ...(quick ? {} : { transport: app.gateway.transport, planner: (candidate: string | undefined) => app.plannerModel(candidate) }),
    ...(liveModels ? { liveModels } : {}),
    marketCacheDir: freevibePaths().cache,
    signal,
  }), "plan");
  const byRef = new Map(app.liveModels.map((m) => [m.ref, m]));
  const newNames = plan.newModels.map((ref) => byRef.get(ref)?.displayName ?? ref.split("/").at(-1) ?? ref);
  app.commit(EMPTY_SAFE, ...planCardLines(plan, newNames, ctx), EMPTY_SAFE);
  const question = plan.budgetUsd !== undefined ? ui(CONFIRM_COPY.planApplyBudgetTitle) : ui(CONFIRM_COPY.planApplyTitle);
  if (await confirm(app, question)) {
    await applyPlan(app, plan, quick);
    return;
  }
  // Cancel is the card's default (Enter): say that nothing changed instead of ending in silence.
  app.commit(ui({ en: "Plan not applied. Your roles are unchanged.", es: "Plan no aplicado. Tus roles siguen igual." }));
}
