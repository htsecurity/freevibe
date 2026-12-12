/**
 * `freevibe -p` picks a concrete session model: the --model flag, the project's saved model, a saved
 * coder role, else the automatic coder, but only a free one unless a ceiling above $0 is saved (nobody
 * watches a -p run). Before, a new folder ran on the freevibe/agent alias, whose window is unknown when
 * one candidate is a router, so the session budgeted 32k and hid old tool results early.
 */
import { describe, expect, it } from "vitest";
import { loadCatalog } from "../src/catalog/load.js";
import { agentRoutingContext, sessionModelProfile } from "../src/agent/session-window.js";
import { singleModelRoles } from "../src/agent/orchestrator/model-team.js";
import { appStartCoder, headlessRoles, headlessSessionModel, headlessSetup, type RoleState } from "../src/agent/orchestrator/session-roles.js";
import { resolveModel } from "../src/gateway/targets.js";
import type { Runtime } from "../src/lib/runtime.js";
import type { LiveModelInfo } from "../src/providers/live-catalog.js";
import { keysFor, testCatalog, testConfig } from "./helpers/fixtures.js";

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

describe("app session start coder (TUI and web, S7-R2-04)", () => {
  const input = { runtime, liveModels: [...FREE, PAID_BEST], state: STATE };
  it("an automatic coder the live list prices as paid gives way to the free-only coder without a ceiling", () => {
    expect(appStartCoder({ ...input, coder: PAID_BEST.ref })?.endsWith(":free")).toBe(true);
  });

  it("a ceiling above $0 or a saved coder role keeps the paid coder", () => {
    expect(appStartCoder({ ...input, state: { ...STATE, budgetUsd: 5 }, coder: PAID_BEST.ref })).toBe(PAID_BEST.ref);
    expect(appStartCoder({ ...input, state: { ...STATE, roleModels: { coder: PAID_BEST.ref } }, coder: PAID_BEST.ref })).toBe(PAID_BEST.ref);
  });

  it("a $0 ceiling is no opt-in; a free or unlisted coder is kept as it is", () => {
    expect(appStartCoder({ ...input, state: { ...STATE, budgetUsd: 0 }, coder: PAID_BEST.ref })?.endsWith(":free")).toBe(true);
    expect(appStartCoder({ ...input, coder: FREE[0]?.ref })).toBe(FREE[0]?.ref);
    expect(appStartCoder({ ...input, liveModels: [], coder: "alpha/alpha-coder" })).toBe("alpha/alpha-coder");
  });

  it("with only paid models live, no free coder: undefined (the session default)", () => {
    expect(appStartCoder({ ...input, liveModels: [PAID_BEST], coder: PAID_BEST.ref })).toBeUndefined();
  });
});

describe("app session start coder with no live price (S7-R3-01)", () => {
  /** alpha bills (catalog tier "paid", as anthropic/openai/deepseek/xai ship); beta is a free tier. */
  function paidAlpha(keys: readonly string[]): Runtime {
    const base = testCatalog({ alpha: "http://127.0.0.1:9/v1", beta: "http://127.0.0.1:9/v1" });
    const catalog = { ...base, providers: base.providers.map((p) => (p.id === "alpha" ? { ...p, tier: "paid" as const, billing: "possible" as const } : p)) };
    return { catalog, config: testConfig(), keys: keysFor(...keys) } as unknown as Runtime;
  }

  it("a paid-tier catalog coder the live list does not show never starts without a cap: the free-tier catalog coder does", () => {
    const paidRuntime = paidAlpha(["ALPHA_API_KEY", "BETA_API_KEY"]);
    const coder = headlessRoles({ runtime: paidRuntime, liveModels: [], state: STATE }).coder;
    expect(coder).toBe("alpha/alpha-coder");
    expect(appStartCoder({ runtime: paidRuntime, liveModels: [], state: STATE, coder })).toBe("beta/beta-coder");
  });

  it("only the paid-tier provider keyed and no live data: no automatic coder (the session default)", () => {
    const paidRuntime = paidAlpha(["ALPHA_API_KEY"]);
    expect(appStartCoder({ runtime: paidRuntime, liveModels: [], state: STATE, coder: "alpha/alpha-coder" })).toBeUndefined();
  });

  it("a free live list that does not show the paid-tier coder: the free live coder", () => {
    const paidRuntime = paidAlpha(["ALPHA_API_KEY", "BETA_API_KEY"]);
    const started = appStartCoder({ runtime: paidRuntime, liveModels: FREE, state: STATE, coder: "alpha/alpha-coder" });
    expect(FREE.map((m) => m.ref)).toContain(started);
  });

  it("the shipped free routes (freevibe/agent's base, the session default) name no paid-tier provider", async () => {
    const shipped = await loadCatalog();
    const paid = new Set(shipped.providers.filter((provider) => provider.tier === "paid").map((provider) => provider.id));
    const named = shipped.routes.flatMap((route) => route.candidates.filter((candidate) => paid.has(candidate.provider)).map((candidate) => `${route.alias} → ${candidate.provider}`));
    expect(paid.size).toBeGreaterThan(0);
    expect(named).toEqual([]);
  });

  it("a cap above $0 or a saved coder role keeps the paid-tier coder", () => {
    const paidRuntime = paidAlpha(["ALPHA_API_KEY", "BETA_API_KEY"]);
    expect(appStartCoder({ runtime: paidRuntime, liveModels: [], state: { ...STATE, budgetUsd: 5 }, coder: "alpha/alpha-coder" })).toBe("alpha/alpha-coder");
    expect(appStartCoder({ runtime: paidRuntime, liveModels: [], state: { ...STATE, roleModels: { coder: "alpha/alpha-coder" } }, coder: "alpha/alpha-coder" })).toBe("alpha/alpha-coder");
  });
});

describe("-p with the team off (one model for everything)", () => {
  const SINGLE = live("kilo/acme/f:free", "acme", 30);
  const input = { runtime, liveModels: [...FREE, PAID_BEST, SINGLE], state: { ...STATE, autoAdvisor: true, autoSubtasks: true }, projectModel: undefined };
  const model = headlessSetup({ ...input, team: false, catalogFree: [] }).model ?? "";

  it("headlessSetup with the team off gives every role the session model, no fallback and no helpers", () => {
    expect(model).not.toBe("");
    expect(headlessSetup({ ...input, team: false, catalogFree: [] })).toMatchObject({ withFallback: false, team: { autoAdvisor: false, autoSubtasks: false, roles: singleModelRoles(model) } });
  });

  it("headlessSetup with the team off ignores a saved coder role and a saved route, and starts on singleStartModel", () => {
    const only = { ...input, liveModels: [SINGLE] };
    expect(headlessSetup({ ...only, team: false, catalogFree: [], state: { ...only.state, roleModels: { coder: "beta/b" } }, projectModel: "freevibe/agent" }).model).toBe("kilo/acme/f:free");
  });

  it("headlessSetup with the team off takes the flag, then a concrete project model", () => {
    expect(headlessSetup({ ...input, team: false, catalogFree: [], flag: "alpha/alpha-coder", projectModel: "beta/beta-coder" }).model).toBe("alpha/alpha-coder");
    expect(headlessSetup({ ...input, team: false, catalogFree: [], projectModel: "beta/beta-coder" }).model).toBe("beta/beta-coder");
    expect(headlessSetup({ ...input, team: false, catalogFree: [], projectModel: "freevibe/agent-private" }).model).toBe("freevibe/agent-private");
  });

  it("headlessSetup with the team off keeps a local-only pin: the local route is never replaced by a free cloud model", () => {
    expect(headlessSetup({ ...input, team: false, catalogFree: ["kilo/acme/fixed:free"], projectModel: "freevibe/agent-local" }).model).toBe("freevibe/agent-local");
  });

  it("headlessSetup with the team off and no free model anywhere has no model (the caller refuses to run)", () => {
    expect(headlessSetup({ ...input, liveModels: [PAID_BEST], team: false, catalogFree: ["kilo/kilo-auto/free"] }).model).toBeUndefined();
  });

  it("headlessSetup with the team on is today's -p: the saved team, the fallback and the session model rule", () => {
    const state = { ...input.state, autoAdvisor: false, roleModels: { coder: PAID_BEST.ref } };
    expect(headlessSetup({ ...input, state, team: true, catalogFree: [] })).toEqual({
      model: headlessSessionModel({ ...input, state }),
      team: { roles: headlessRoles({ ...input, state }), autoAdvisor: false, autoSubtasks: true },
      withFallback: true,
    });
  });
});
