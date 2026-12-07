import { describe, expect, it } from "vitest";
import { bundledCatalogDir, loadCatalogFrom } from "../src/catalog/load.js";
import { userConfigSchema } from "../src/lib/config.js";
import { mergeCustomProviders } from "../src/lib/runtime.js";
import { autoAssignRoles } from "../src/agent/orchestrator/roles.js";
import { buildUsageMaximizationPlan } from "../src/agent/orchestrator/planner.js";
import type { TargetContext } from "../src/gateway/targets.js";

const bundled = await loadCatalogFrom(bundledCatalogDir());

function makeCtx(keys: Record<string, string>, extraConfig: Record<string, unknown> = {}): TargetContext {
  const config = userConfigSchema.parse({ token: "fv-local-12345678901234567890", ...extraConfig });
  const catalog = mergeCustomProviders(bundled, config);
  return {
    catalog,
    config,
    keys: Object.fromEntries(Object.entries(keys).map(([k, v]) => [k, { value: v, source: "env" as const }])),
  };
}

describe("multi-model role orchestrator & usage maximization planner", () => {
  it("automatically selects Haiku as advisor when Anthropic is connected alongside free providers", () => {
    const ctx = makeCtx({
      ANTHROPIC_API_KEY: "sk-ant-demo",
      GROQ_API_KEY: "gsk_demo",
      GEMINI_API_KEY: "AIzaDemo",
    });
    const roles = autoAssignRoles(ctx, { preference: "balanced" });
    expect(roles.advisor).toBe("anthropic/claude-haiku-4-5");
    expect(roles.coder).toBe("anthropic/claude-sonnet-4-6");
    expect(roles.architect).toBe("anthropic/claude-opus-4-6");
    expect(roles.worker).toBe("groq/qwen/qwen3.8-27b");
  });

  it("prefers free models first when preference is free-first", () => {
    const ctx = makeCtx({
      ANTHROPIC_API_KEY: "sk-ant-demo",
      GEMINI_API_KEY: "AIzaDemo",
      GROQ_API_KEY: "gsk_demo",
    });
    const roles = autoAssignRoles(ctx, { preference: "free-first" });
    expect(roles.advisor?.startsWith("gemini/") || roles.advisor?.startsWith("groq/")).toBe(true);
    expect(roles.coder?.startsWith("gemini/") || roles.coder?.startsWith("groq/")).toBe(true);
  });

  it("builds a usage maximization plan honoring user-requested models", () => {
    const ctx = makeCtx({
      ANTHROPIC_API_KEY: "sk-ant-demo",
      GROQ_API_KEY: "gsk_demo",
    });
    const plan = buildUsageMaximizationPlan(ctx, {
      requestedModels: ["claude-sonnet-4-6", "claude-haiku-4-5"],
    });
    expect(plan.assignments.coder).toBe("anthropic/claude-sonnet-4-6");
    expect(plan.assignments.advisor).toBe("anthropic/claude-haiku-4-5");
    expect(plan.assignments.worker).toBe("anthropic/claude-haiku-4-5");
    expect(plan.estimatedPrimarySavingsPct).toBeGreaterThanOrEqual(45);
    expect(plan.steps.length).toBeGreaterThanOrEqual(4);
  });

  it("merges custom OpenAI/Anthropic-compatible APIs into the runtime catalog", () => {
    const ctx = makeCtx(
      { MY_CUSTOM_KEY: "secret-123" },
      {
        customProviders: [
          {
            id: "fireworks",
            name: "Fireworks AI",
            protocol: "openai",
            baseUrl: "https://api.fireworks.ai/inference/v1",
            keyEnv: "MY_CUSTOM_KEY",
            tier: "paid",
            models: [{ id: "accounts/fireworks/models/qwen3-coder", tags: ["coder", "tools"] }],
          },
        ],
      },
    );
    const provider = ctx.catalog.providers.find((p) => p.id === "fireworks");
    expect(provider?.name).toBe("Fireworks AI");
    expect(provider?.models[0]?.id).toBe("accounts/fireworks/models/qwen3-coder");
  });
});
