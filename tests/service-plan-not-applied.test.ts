/**
 * S7-R3-03: a web plan apply that does not run (its card cancelled because an activity started, or its "yes"
 * refused to start) tells the clients so in an `info` notice, keeps the plan to apply again, and reports
 * the outcome (`planOutcome`) the Plan page reads, so the page never says "applied" for nothing.
 */
import { describe, expect, it } from "vitest";
import { createAgentService } from "../src/agent/service/agent-service.js";
import type { PlanPort } from "../src/agent/service/plan-control.js";
import type { ServiceEvent } from "../src/agent/service/service-event.js";
import type { CustomPlanResult } from "../src/agent/orchestrator/custom-planner.js";
import type { Redactor } from "../src/agent/types.js";

const redactor: Redactor = { redact: (text) => text, redactCommandOutput: (text) => text, longestSecret: 0 };
const WEB = { id: "tab-1", kind: "web" } as const;
const settle = async (): Promise<void> => { for (let i = 0; i < 8; i += 1) await Promise.resolve(); };

const PLAN = {
  source: "data", title: "Plan", summary: "Resumen", hours: 4, effort: "high", preference: "best-quality",
  assignments: { coder: "kilo/acme/free-a:free" },
  roleNotes: {}, roleDetails: {}, recommendations: [], missingApiTips: [], projection: {}, scannedModelsCount: 3, newModels: [], overBudget: false,
} as unknown as CustomPlanResult;

function rig() {
  const applied: unknown[] = [];
  const events: ServiceEvent[] = [];
  let release: () => void = () => undefined;
  let holdNextBuild = false;
  const plans: PlanPort = {
    open: () => true,
    build: async () => {
      if (holdNextBuild) await new Promise<void>((resolve) => { release = resolve; });
      return PLAN;
    },
    paidCoder: () => false,
    apply: async (change) => { applied.push(change); },
  };
  const service = createAgentService({
    scope: { kind: "project", pid: "p1" }, redactor: () => redactor, timeZone: "UTC",
    quotaFacts: (_question, at) => ({ model: "kilo/m", waitUntil: { at, basis: "freevibe" }, addKeySuggestions: [] }),
    plans, local: { onServiceEvent: (event) => events.push(event) },
  });
  return { service, applied, events, holdBuild: () => { holdNextBuild = true; }, releaseBuild: () => release() };
}

const notices = (events: readonly ServiceEvent[]): ServiceEvent[] => events.filter((event) => event.type === "info");

describe("S7-R3-03: a plan apply that does not run", () => {
  it("its card cancelled by an activity that starts: an info notice, the plan kept, outcome not-applied", async () => {
    const { service, applied, events, holdBuild, releaseBuild } = rig();
    const card = await service.plan({ kind: "quick" });
    if (card.status !== "planned") throw new Error("no plan");
    expect(await service.applyPlan(card.planId, WEB)).toMatchObject({ status: "awaiting-consent" });
    expect(service.planOutcome(card.planId)).toBe("pending");
    holdBuild();
    const other = service.plan({ kind: "quick" });
    await settle();
    expect(service.pending()).toEqual([]);
    expect(applied).toEqual([]);
    expect(notices(events)).toEqual([{ type: "info", tone: "warn", text: {
      en: "The plan was not applied: a task is running. Apply it again when it ends.",
      es: "El plan no se aplicó: hay una tarea en marcha. Vuelve a aplicarlo cuando termine.",
    } }]);
    expect(service.planOutcome(card.planId)).toBe("not-applied");
    releaseBuild();
    await other;
    expect(await service.applyPlan(card.planId, WEB)).toMatchObject({ status: "awaiting-consent" });
    const [prompt] = service.pending();
    if (!prompt) throw new Error("no card");
    service.answer(prompt.id, { value: "yes" }, WEB);
    await settle();
    expect(applied).toHaveLength(1);
    expect(service.planOutcome(card.planId)).toBe("applied");
    await expect(service.applyPlan(card.planId, WEB)).resolves.toEqual({ status: "refused", code: "unknown-plan" });
  });

  it("No on its card: no notice, outcome not-applied, the plan can still be applied", async () => {
    const { service, applied, events } = rig();
    const card = await service.plan({ kind: "quick" });
    if (card.status !== "planned") throw new Error("no plan");
    await service.applyPlan(card.planId, WEB);
    const [prompt] = service.pending();
    if (!prompt) throw new Error("no card");
    service.answer(prompt.id, { value: "cancel" }, WEB);
    await settle();
    expect(applied).toEqual([]);
    expect(notices(events)).toEqual([]);
    expect(service.planOutcome(card.planId)).toBe("not-applied");
    expect(await service.applyPlan(card.planId, WEB)).toMatchObject({ status: "awaiting-consent" });
  });

  it("an unknown or expired planId: outcome unknown", () => {
    const { service } = rig();
    expect(service.planOutcome("AAAAAAAAAAAAAAAAAAAAAA")).toBe("unknown");
  });
});
