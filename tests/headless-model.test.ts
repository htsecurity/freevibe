/**
 * `freevibe -p` picks a concrete session model: the --model flag, the project's saved model, a saved
 * coder role, else the automatic coder, but only a free one unless a ceiling above $0 is saved (nobody
 * watches a -p run). Before, a new folder ran on the freevibe/agent alias, whose window is unknown when
 * one candidate is a router, so the session budgeted 32k and hid old tool results early.
 */
import { describe, expect, it } from "vitest";
import { loadCatalog } from "../src/catalog/load.js";
import { agentRoutingContext, sessionModelProfile } from "../src/agent/session-window.js";
import { headlessRoles, headlessSessionModel, type RoleState } from "../src/agent/orchestrator/session-roles.js";
import { resolveModel } from "../src/gateway/targets.js";
import type { Runtime } from "../src/lib/runtime.js";
import type { LiveModelInfo } from "../src/providers/live-catalog.js";
import { testCatalog, testConfig } from "./helpers/fixtures.js";

function live(ref: string, vendor: string, coding: number, paid = false): LiveModelInfo {
  const [providerId = "", ...rest] = ref.split("/");
  const modelId = rest.join("/");
  return {
    ref, providerId, providerName: providerId, modelId, displayName: modelId,
    inputPer1M: paid ? 0.3 : 0, outputPer1M: paid ? 1.2 : 0, isFree: !paid, contextLength: 200_000, supportsTools: true, isChinese: false,
    quality: coding, speed: 50, keyState: "key", vendor, general: coding, coding, confidence: 1, capabilitySource: "measured",
    isNew: false, expiresSoon: false, superseded: false, eligible: true, reasoning: true,
  };
}

const runtime: Runtime = { catalog: testCatalog({ alpha: "http://127.0.0.1:9/v1", beta: "http://127.0.0.1:9/v1" }), config: testConfig(), keys: {} } as unknown as Runtime;
const FREE = [live("openrouter/nvidia/nemotron-ultra:free", "nvidia", 45), live("openrouter/z-ai/glm:free", "z-ai", 38)];
const PAID_BEST = live("openrouter/deepseek/deepseek-v4", "deepseek", 70, true);
const STATE: RoleState = { roleModels: {}, tierPreference: "balanced", effort: "medium" };

describe("-p session model", () => {
  it("with no flag and no saved model, uses a concrete free coder from the live models, not the alias", () => {
    const model = headlessSessionModel({ runtime, liveModels: FREE, state: STATE, projectModel: undefined });
    expect(model).not.toBe("freevibe/agent");
    expect(FREE.map((m) => m.ref)).toContain(model);
  });

  it("never starts on a paid automatic coder without a ceiling, even when it scores best", () => {
    expect(headlessRoles({ runtime, liveModels: [...FREE, PAID_BEST], state: STATE }).coder).toBe(PAID_BEST.ref);
    const model = headlessSessionModel({ runtime, liveModels: [...FREE, PAID_BEST], state: STATE, projectModel: undefined });
    expect(model?.endsWith(":free")).toBe(true);
  });

  it("a ceiling above $0 lets the paid automatic coder run", () => {
    expect(headlessSessionModel({ runtime, liveModels: [...FREE, PAID_BEST], state: { ...STATE, budgetUsd: 20 }, projectModel: undefined })).toBe(PAID_BEST.ref);
  });

  it("the flag, then the saved project model, then a saved coder role come first, paid or not", () => {
    const state: RoleState = { ...STATE, roleModels: { coder: PAID_BEST.ref } };
    const input = { runtime, liveModels: [...FREE, PAID_BEST], state };
    expect(headlessSessionModel({ ...input, flag: "alpha/alpha-coder", projectModel: "beta/beta-coder" })).toBe("alpha/alpha-coder");
    expect(headlessSessionModel({ ...input, projectModel: "beta/beta-coder" })).toBe("beta/beta-coder");
    expect(headlessSessionModel({ ...input, projectModel: undefined })).toBe(PAID_BEST.ref);
  });

  it("with no live models and no free catalog pick, leaves the session default", () => {
    const model = headlessSessionModel({ runtime, liveModels: [], state: STATE, projectModel: undefined });
    expect(model === undefined || model.endsWith(":free")).toBe(true);
  });

  it("the chosen model has a known window where the freevibe/agent alias has none (shipped catalog)", async () => {
    const catalog = await loadCatalog();
    const shipped = { catalog, config: testConfig(), keys: { OPENROUTER_API_KEY: { value: "sk-or-test", source: "file" as const } } } as unknown as Runtime;
    const context = agentRoutingContext(shipped, undefined);
    const resolved = resolveModel("freevibe/agent", context);
    const targets = resolved.ok ? resolved.targets.map((t) => `${t.provider.id}/${t.model}`) : [];
    // The routers in the alias (kilo-auto) publish no context; every concrete model does.
    const liveModels = targets.filter((ref) => !ref.startsWith("kilo/kilo-auto")).map((ref, i) => live(ref, `v${i}`, 40 - i));
    expect(sessionModelProfile({ model: "freevibe/agent", context, liveModels }).window).toBeUndefined();
    const model = headlessSessionModel({ runtime: shipped, liveModels, state: STATE, projectModel: undefined });
    expect(model).toBeDefined();
    expect(sessionModelProfile({ model: model ?? "", context, liveModels }).window).toBe(200_000);
  });
});
