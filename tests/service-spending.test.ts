/**
 * Effort, the spend ceiling and the goal at service level (web spec §1.4 setEffort/setBudget/setGoal, §8.5,
 * §8.8, S7 "Service"): each change goes live in the session (effort, the meter's ceiling), is saved through
 * the port, and refreshes the status. A ceiling of 0 means free models only (the TUI's /maxcost 0) and
 * `undefined` removes it. A goal with `start` begins a text turn through the input queue, never a `!`
 * command or a slash command.
 */
import { describe, expect, it } from "vitest";
import { createAgentService } from "../src/agent/service/agent-service.js";
import { type SpendingChange, type SpendingPort } from "../src/agent/service/spending-control.js";
import type { ServiceEvent } from "../src/agent/service/service-event.js";
import type { StatusSnapshot } from "../src/agent/service/status.js";
import type { EffortLevel, Redactor } from "../src/agent/types.js";

const redactor: Redactor = { redact: (text) => text, redactCommandOutput: (text) => text, longestSecret: 0 };
const WEB = { id: "tab-1", kind: "web" } as const;
const SNAPSHOT = { marker: "status" } as unknown as StatusSnapshot;

interface Rig {
  readonly service: ReturnType<typeof createAgentService>;
  readonly efforts: EffortLevel[];
  readonly limits: (number | undefined)[];
  readonly saved: SpendingChange[];
  readonly dispatched: string[];
  readonly statuses: () => number;
}

function rig(options: { readonly session?: boolean; readonly spent?: number } = {}): Rig {
  const efforts: EffortLevel[] = [];
  const limits: (number | undefined)[] = [];
  const saved: SpendingChange[] = [];
  const dispatched: string[] = [];
  const local: ServiceEvent[] = [];
  const port: SpendingPort = {
    open: () => options.session !== false,
    applyEffort: (effort) => { efforts.push(effort); },
    applyLimit: (ceiling) => { limits.push(ceiling); },
    spent: () => options.spent ?? 0.25,
    save: async (change) => { saved.push(change); },
  };
  const service = createAgentService({
    scope: { kind: "project", pid: "p1" }, redactor: () => redactor, timeZone: "UTC",
    quotaFacts: (_question, at) => ({ model: "kilo/m", waitUntil: { at, basis: "freevibe" }, addKeySuggestions: [] }),
    local: { onServiceEvent: (event) => local.push(event) },
    spending: port,
    dispatch: async (text) => { dispatched.push(text); },
    snapshot: () => SNAPSHOT,
  });
  return { service, efforts, limits, saved, dispatched, statuses: () => local.filter((event) => event.type === "status").length };
}

describe("setEffort", () => {
  it("sets the session's effort, saves it and refreshes the status", async () => {
    const { service, efforts, saved, statuses } = rig();
    await expect(service.setEffort("high")).resolves.toEqual({ status: "applied" });
    expect(efforts).toEqual(["high"]);
    expect(saved).toEqual([{ effort: "high" }]);
    expect(statuses()).toBe(1);
  });

  it("is refused without a session and changes nothing", async () => {
    const { service, efforts, saved } = rig({ session: false });
    await expect(service.setEffort("max")).resolves.toEqual({ status: "refused", code: "no-session" });
    expect(efforts).toEqual([]);
    expect(saved).toEqual([]);
  });
});

describe("setBudget", () => {
  it("sets the meter's ceiling and saves it; the answer carries the spend", async () => {
    const { service, limits, saved, statuses } = rig({ spent: 1.5 });
    await expect(service.setBudget(20)).resolves.toEqual({ status: "applied", spentUsd: 1.5, budgetUsd: 20 });
    expect(limits).toEqual([20]);
    expect(saved).toEqual([{ budgetUsd: 20 }]);
    expect(statuses()).toBe(1);
  });

  it("0 means free models only (as /maxcost 0), not no ceiling", async () => {
    const { service, limits, saved } = rig();
    await expect(service.setBudget(0)).resolves.toMatchObject({ status: "applied", budgetUsd: 0 });
    expect(limits).toEqual([0]);
    expect(saved).toEqual([{ budgetUsd: 0 }]);
  });

  it("undefined removes the ceiling", async () => {
    const { service, limits, saved } = rig();
    const result = await service.setBudget(undefined);
    expect(result).toEqual({ status: "applied", spentUsd: 0.25 });
    expect(limits).toEqual([undefined]);
    expect(saved).toEqual([{ budgetUsd: undefined }]);
  });

  it.each([-1, Number.NaN, Number.POSITIVE_INFINITY, 10_001])("refuses %s and keeps the ceiling", async (usd) => {
    const { service, limits, saved } = rig();
    await expect(service.setBudget(usd)).resolves.toEqual({ status: "refused", code: "invalid-budget" });
    expect(limits).toEqual([]);
    expect(saved).toEqual([]);
  });
});

describe("setGoal", () => {
  it("saves the goal; with a ceiling it sets the ceiling first, as /goal text /maxcost n", async () => {
    const { service, limits, saved, dispatched } = rig();
    await expect(service.setGoal("arregla los tests", WEB, { budgetUsd: 5 })).resolves.toEqual({ status: "applied", goal: "arregla los tests", started: false });
    expect(limits).toEqual([5]);
    expect(saved).toEqual([{ budgetUsd: 5 }, { goal: "arregla los tests" }]);
    expect(dispatched).toEqual([]);
  });

  it("undefined clears the goal", async () => {
    const { service, saved } = rig();
    await expect(service.setGoal(undefined, WEB)).resolves.toEqual({ status: "applied", started: false });
    expect(saved).toEqual([{ goal: undefined }]);
  });

  it("start begins a text turn with the goal through the input queue", async () => {
    const { service, dispatched } = rig();
    await expect(service.setGoal("explica el proyecto", WEB, { start: true })).resolves.toMatchObject({ started: true });
    await service.idle();
    expect(dispatched).toEqual(["explica el proyecto"]);
  });

  it.each(["!rm -rf build", "/modo completo", "  !ls"])("start never runs %j as a command: refused before anything is saved", async (goal) => {
    const { service, saved, dispatched } = rig();
    await expect(service.setGoal(goal, WEB, { start: true, budgetUsd: 3 })).resolves.toEqual({ status: "refused", code: "not-a-prompt" });
    await service.idle();
    expect(saved).toEqual([]);
    expect(dispatched).toEqual([]);
  });

  it("a goal over 2,000 characters is refused", async () => {
    const { service, saved } = rig();
    await expect(service.setGoal("x".repeat(2_001), WEB)).resolves.toEqual({ status: "refused", code: "invalid-goal" });
    expect(saved).toEqual([]);
  });
});
