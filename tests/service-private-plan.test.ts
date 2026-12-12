/**
 * setPrivate and plan/applyPlan at service level (web spec §1.4, §8.6, P26, P31, S7 "Service"):
 *  - setPrivate switches to the agent-private route (no price consent: an agent route); a web client whose
 *    local model has no tools is then offered `confirm/local-setup`; the TUI draws that question itself.
 *  - plan builds a plan as the `plan` activity and holds it server-side under a 128-bit planId; applyPlan
 *    takes it once (single use, it expires). A web client gets `confirm/plan-apply`, with a paid line when the
 *    plan's coder is paid; nothing is saved before "yes". The change never clears an existing cap.
 */
import { describe, expect, it } from "vitest";
import { createAgentService } from "../src/agent/service/agent-service.js";
import type { ModelPort } from "../src/agent/service/model-control.js";
import { planChange, PLAN_TTL_MS, type PlanChange, type PlanPort } from "../src/agent/service/plan-control.js";
import { TUI_CLIENT } from "../src/agent/service/prompt-broker.js";
import type { CustomPlanResult } from "../src/agent/orchestrator/custom-planner.js";
import type { Redactor } from "../src/agent/types.js";
import { catalog } from "./app-views-fixtures.js";

const redactor: Redactor = { redact: (text) => text, redactCommandOutput: (text) => text, longestSecret: 0 };
const WEB = { id: "tab-1", kind: "web" } as const;
const settle = async (): Promise<void> => { for (let i = 0; i < 5; i += 1) await Promise.resolve(); };

const PLAN = {
  source: "data", title: "Plan", summary: "Resumen", hours: 4, effort: "high", preference: "best-quality",
  assignments: { coder: "openrouter/acme/paid-a", advisor: "kilo/acme/free-a:free" },
  roleNotes: {}, roleDetails: {}, recommendations: [], missingApiTips: [], projection: {}, scannedModelsCount: 3, newModels: [], overBudget: false,
} as unknown as CustomPlanResult;

interface RigOptions {
  readonly localReady?: boolean;
  readonly paidCoder?: boolean;
  readonly plan?: CustomPlanResult;
  readonly clock?: () => number;
}

function rig(options: RigOptions = {}) {
  const applied: { ref: string; pin: boolean }[] = [];
  const planApplied: PlanChange[] = [];
  const built: unknown[] = [];
  const models: ModelPort = {
    current: () => applied.at(-1)?.ref ?? "kilo/acme/free-a:free",
    live: () => [], offers: () => [], runtime: () => ({ catalog }),
    apply: async (ref, pin) => { applied.push({ ref, pin }); },
    localReady: () => options.localReady ?? true,
  };
  const plans: PlanPort = {
    open: () => true,
    build: async (request) => { built.push(request); return options.plan ?? PLAN; },
    paidCoder: () => options.paidCoder ?? false,
    apply: async (change) => { planApplied.push(change); },
  };
  const service = createAgentService({
    scope: { kind: "project", pid: "p1" }, redactor: () => redactor, timeZone: "UTC",
    quotaFacts: (_question, at) => ({ model: "kilo/m", waitUntil: { at, basis: "freevibe" }, addKeySuggestions: [] }),
    models, plans, ...(options.clock ? { clock: options.clock } : {}),
  });
  return { service, applied, planApplied, built };
}

describe("setPrivate", () => {
  it("switches to the agent-private route at once and pins it", async () => {
    const { service, applied } = rig();
    await expect(service.setPrivate(WEB)).resolves.toEqual({ status: "applied" });
    expect(applied).toEqual([{ ref: "freevibe/agent-private", pin: true }]);
    expect(service.pending()).toEqual([]);
  });

  it("a web client without a local tools model is offered confirm/local-setup (Cancel preselected)", async () => {
    const { service, applied } = rig({ localReady: false });
    const result = await service.setPrivate(WEB);
    const [prompt] = service.pending();
    expect(result).toEqual({ status: "awaiting-consent", promptId: prompt?.id });
    expect(prompt?.kind).toBe("confirm/local-setup");
    expect(prompt?.card.defaultValue).toBe("cancel");
    expect(applied).toEqual([{ ref: "freevibe/agent-private", pin: true }]);
  });

  it("the TUI asks the local-setup question itself: no broker prompt", async () => {
    const { service } = rig({ localReady: false });
    await expect(service.setPrivate(TUI_CLIENT)).resolves.toEqual({ status: "applied" });
    expect(service.pending()).toEqual([]);
  });
});

describe("planChange (the pure /plan-uso apply rule)", () => {
  it("writes roles, effort, the strategy (custom only), advisor and subtasks on, and turns the model team on", () => {
    expect(planChange(PLAN, false)).toEqual({
      roleModels: PLAN.assignments, effort: "high", tierPreference: "best-quality", autoAdvisor: true, autoSubtasks: true, modelTeam: true,
    });
    expect(planChange(PLAN, true)).not.toHaveProperty("tierPreference");
  });

  it("never clears an existing cap: a plan without a budget has no budget key at all", () => {
    expect(planChange(PLAN, true)).not.toHaveProperty("budgetUsd");
    expect(planChange({ ...PLAN, budgetUsd: 20 }, true)).toMatchObject({ budgetUsd: 20 });
  });
});

describe("plan and applyPlan", () => {
  it("plan holds the plan under a 128-bit id and answers its card", async () => {
    const { service, built } = rig();
    const card = await service.plan({ kind: "custom", text: "toda la tarde, máxima calidad" });
    expect(card.status).toBe("planned");
    if (card.status !== "planned") return;
    expect(card.planId).toMatch(/^[A-Za-z0-9_-]{22}$/u);
    expect(card.plan.title).toBe("Plan");
    expect(built).toEqual([{ kind: "custom", text: "toda la tarde, máxima calidad" }]);
  });

  it("a web apply opens confirm/plan-apply and saves nothing before yes", async () => {
    const { service, planApplied } = rig();
    const card = await service.plan({ kind: "quick" });
    if (card.status !== "planned") throw new Error("no plan");
    const result = await service.applyPlan(card.planId, WEB);
    const [prompt] = service.pending();
    expect(result).toEqual({ status: "awaiting-consent", promptId: prompt?.id });
    expect(prompt?.kind).toBe("confirm/plan-apply");
    expect(planApplied).toEqual([]);
    if (!prompt) return;
    service.answer(prompt.id, { value: "yes" }, WEB);
    await settle();
    expect(planApplied).toEqual([planChange(PLAN, true)]);
  });

  it("cancel applies nothing; a paid coder puts the paid line in the card", async () => {
    const { service, planApplied } = rig({ paidCoder: true });
    const card = await service.plan({ kind: "custom", text: "x" });
    if (card.status !== "planned") throw new Error("no plan");
    await service.applyPlan(card.planId, WEB);
    const [prompt] = service.pending();
    expect(prompt?.card.body.map((line) => line.es).join(" ")).toMatch(/de pago/u);
    if (!prompt) return;
    service.answer(prompt.id, { value: "cancel" }, WEB);
    await settle();
    expect(planApplied).toEqual([]);
  });

  it("a planId is single use", async () => {
    const { service } = rig();
    const card = await service.plan({ kind: "quick" });
    if (card.status !== "planned") throw new Error("no plan");
    await service.applyPlan(card.planId, TUI_CLIENT);
    await expect(service.applyPlan(card.planId, TUI_CLIENT)).resolves.toEqual({ status: "refused", code: "unknown-plan" });
  });

  it("a planId expires", async () => {
    let now = 1_000;
    const { service, planApplied } = rig({ clock: () => now });
    const card = await service.plan({ kind: "quick" });
    if (card.status !== "planned") throw new Error("no plan");
    now += PLAN_TTL_MS + 1;
    await expect(service.applyPlan(card.planId, TUI_CLIENT)).resolves.toEqual({ status: "refused", code: "unknown-plan" });
    expect(planApplied).toEqual([]);
  });

  it("an unknown planId is refused", async () => {
    const { service } = rig();
    await expect(service.applyPlan("AAAAAAAAAAAAAAAAAAAAAA", WEB)).resolves.toEqual({ status: "refused", code: "unknown-plan" });
  });

  it("the TUI confirmed in its own dialog: apply at once", async () => {
    const { service, planApplied } = rig();
    const card = await service.plan({ kind: "quick" });
    if (card.status !== "planned") throw new Error("no plan");
    await expect(service.applyPlan(card.planId, TUI_CLIENT)).resolves.toEqual({ status: "applied" });
    expect(planApplied).toHaveLength(1);
  });
});
