/**
 * Ajustes › Modelos › Plan de uso (web spec §8.6, P31): a text field, "Plan a medida (gasta 1 petición)"
 * and "Plan instantáneo" (no request, no spend), the plan card, then "Aplicar". The plan is made and held
 * by the target project's service; "Aplicar" opens `confirm/plan-apply` (with the paid line when the coder
 * becomes paid) and nothing is saved before "Sí". Every text lands in a text node (SC-9).
 */
import { planeGet, planePost } from "../api.js";
import { byId, el } from "../dom.js";
import type { MessageKey } from "../i18n-strings.js";
import { localized, t } from "../i18n.js";
import { spendUsd } from "../project/model-format.js";
import { showInlineConsent } from "./inline-consent.js";
import { ROLE_KEYS } from "./roles-view.js";
import { applyOf, planOf, planOutcomeOf, type PlanOutcome, type PlanView } from "./settings-data.js";
import { targetProject } from "./target-project.js";

const SOURCE_KEYS: Readonly<Record<PlanView["source"], MessageKey>> = { llm: "planSourceLlm", data: "planSourceData", fallback: "planSourceFallback" };
const EFFORT_KEYS: Readonly<Record<PlanView["effort"], MessageKey>> = { low: "effortLow", medium: "effortMedium", high: "effortHigh", max: "effortMax" };

let onApplied: () => void = () => undefined;

function say(text: string): void {
  byId("plan-note", HTMLElement).textContent = text;
}

function roleLine(role: PlanView["roles"][number]): HTMLElement {
  const facts = [role.name, ...(role.price !== undefined ? [role.price] : []), ...(role.score !== undefined ? [`★ ${role.score}`] : [])];
  return el("li", { className: "row", dataset: { role: role.role } }, [
    el("span", { className: "row-label", text: t(ROLE_KEYS[role.role]) }),
    el("span", { className: "row-desc", text: facts.join(" · ") }),
  ]);
}

function totals(plan: PlanView): string {
  const budget = plan.budgetUsd !== undefined ? t("planBudget", { c: spendUsd(plan.budgetUsd) }) : t("planNoBudget");
  const total = t("planTotal", { c: spendUsd(plan.totalUsd), h: plan.hours });
  return [t("planEffort", { e: t(EFFORT_KEYS[plan.effort]) }), budget, total, ...(plan.overBudget ? [t("planOver")] : [])].join(" · ");
}

function planCard(pid: string, plan: PlanView): HTMLElement {
  const apply = el("button", { type: "button", className: "btn btn-primary", id: "plan-apply", text: t("planApply") });
  apply.addEventListener("click", () => void applyPlan(pid, plan.planId, apply));
  return el("div", { className: "card-confirm plan-card", role: "group", "aria-labelledby": "plan-card-title", dataset: { tone: "normal", source: plan.source } }, [
    el("p", { className: "card-title", id: "plan-card-title", text: plan.title }),
    ...(plan.summary !== "" ? [el("p", { className: "card-body", text: plan.summary })] : []),
    el("p", { className: "group-note", text: t(SOURCE_KEYS[plan.source]) }),
    el("ul", { className: "rows" }, plan.roles.map(roleLine)),
    el("p", { className: "card-body plan-totals", text: totals(plan) }),
    ...(plan.newModels.length > 0 ? [el("p", { className: "group-note", text: t("planNew", { list: plan.newModels.join(", ") }) })] : []),
    el("div", { className: "set-actions" }, [apply]),
  ]);
}

function setBusy(busy: boolean): void {
  byId("plan-custom", HTMLButtonElement).disabled = busy;
  byId("plan-quick", HTMLButtonElement).disabled = busy;
}

async function makePlan(kind: "quick" | "custom"): Promise<void> {
  const pid = targetProject()?.pid;
  if (pid === undefined) return say(t("setNoProject"));
  const text = byId("plan-text", HTMLInputElement).value.trim();
  if (kind === "custom" && text === "") return say(t("planNeedsText"));
  setBusy(true);
  say(t("planWorking"));
  byId("plan-confirm", HTMLElement).replaceChildren();
  const result = await planePost(`/app/api/projects/${pid}/plan`, kind === "custom" ? { kind, text } : { kind }, planOf);
  setBusy(false);
  if (!result.ok) {
    byId("plan-card", HTMLElement).replaceChildren();
    return say(result.message !== undefined ? localized(result.message) : t("planFailed"));
  }
  say("");
  const card = planCard(pid, result.data);
  byId("plan-card", HTMLElement).replaceChildren(card);
  byId("plan-apply", HTMLButtonElement).focus();
}

/**
 * How long the page waits, after "Sí", for the server to say what became of the apply: it runs as the
 * project's plan activity after the answer (S7-R2-01) and may wait on app.json's lock.
 */
const OUTCOME_POLL_MS = 200;
const OUTCOME_POLLS = 50;

/** The apply's outcome once it is no longer pending (S7-R3-03), or "pending" after the polls. */
async function settledOutcome(pid: string, planId: string): Promise<PlanOutcome> {
  for (let poll = 0; poll < OUTCOME_POLLS; poll += 1) {
    const result = await planeGet(`/app/api/projects/${pid}/plan/${planId}`, planOutcomeOf);
    if (result.ok && result.data !== "pending") return result.data;
    await new Promise((resolve) => setTimeout(resolve, OUTCOME_POLL_MS));
  }
  return "pending";
}

/** Says "applied" only when the server ran the apply; a busy refusal keeps the plan card to apply again. */
function showOutcome(outcome: PlanOutcome, button: HTMLButtonElement): void {
  if (outcome === "not-applied") {
    button.disabled = false;
    return say(t("planNotAppliedBusy"));
  }
  byId("plan-card", HTMLElement).replaceChildren();
  say(t(outcome === "applied" ? "planApplied" : "planNotApplied"));
  onApplied();
}

async function applyPlan(pid: string, planId: string, button: HTMLButtonElement): Promise<void> {
  button.disabled = true;
  const result = await planePost(`/app/api/projects/${pid}/plan/${planId}/apply`, {}, applyOf);
  if (!result.ok) {
    button.disabled = false;
    return say(result.message !== undefined ? localized(result.message) : t("planFailed"));
  }
  if (result.data.status === "applied") return showOutcome("applied", button);
  showInlineConsent(byId("plan-confirm", HTMLElement), "plan-confirm-title", result.data, (value) => {
    if (value !== "yes") {
      byId("plan-card", HTMLElement).replaceChildren();
      return say(t("planNotApplied"));
    }
    // Even a refused answer (the card was cancelled because a task started) has an outcome to report.
    void settledOutcome(pid, planId).then((outcome) => showOutcome(outcome, button));
  });
}

export function initPlan(applied: () => void): void {
  onApplied = applied;
  byId("plan-form", HTMLFormElement).addEventListener("submit", (event) => {
    event.preventDefault();
    void makePlan("custom");
  });
  byId("plan-quick", HTMLButtonElement).addEventListener("click", () => void makePlan("quick"));
}
