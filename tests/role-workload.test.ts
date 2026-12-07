import { describe, expect, it } from "vitest";
import { ROLE_WORKLOAD, projectSessionBudget } from "../src/agent/orchestrator/pricing.js";

describe("ROLE_WORKLOAD (A3 item 4)", () => {
  it("shares add up to every request of the session", () => {
    const total = Object.values(ROLE_WORKLOAD).reduce((sum, role) => sum + role.share, 0);
    expect(total).toBeCloseTo(1, 6);
  });

  it("bills the architect only for the escalations and fallbacks it really serves; the coder carries the rest", () => {
    expect(ROLE_WORKLOAD.architect.share).toBeGreaterThan(0);
    expect(ROLE_WORKLOAD.architect.share).toBeLessThanOrEqual(0.06);
    expect(ROLE_WORKLOAD.coder.share).toBeGreaterThanOrEqual(0.44);
  });

  it("the plan card shows the architect's real share", () => {
    const plan = projectSessionBudget({ architect: "openrouter/a/arch", coder: "openrouter/b/coder" }, { hours: 4, effort: "medium" });
    expect(plan.roles.find((role) => role.role === "architect")?.sharePct).toBe(Math.round(ROLE_WORKLOAD.architect.share * 100));
  });
});
