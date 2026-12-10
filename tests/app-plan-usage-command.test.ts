import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseBudgetHints } from "../src/agent/orchestrator/custom-planner.js";
import type { TierPreference } from "../src/agent/orchestrator/roles.js";
import type { ChatEvent, ChatRequest, Transport } from "../src/agent/types.js";
import { readAppState, updateAppState, type AppState } from "../src/app/app-state.js";
import { quickPlanPrompt, usagePlanCommand, type PlanUsageApp } from "../src/app/commands/plan-usage.js";
import { userConfigSchema } from "../src/lib/config.js";
import { mergeCustomProviders } from "../src/lib/runtime.js";
import type { SafeText } from "../src/lib/safe-text.js";
import type { LiveModelInfo } from "../src/providers/live-catalog.js";
import type { ChoicePrompt } from "../src/tui/screen.js";
import type { TargetContext } from "../src/gateway/targets.js";
import { catalog, NOW, plain, viewContext } from "./app-views-fixtures.js";
import { useTempHome } from "./helpers/catalog-files.js";

const DAY = 86_400_000;

function model(id: string, over: Partial<LiveModelInfo> = {}): LiveModelInfo {
  return {
    ref: `openrouter/${id}`,
    providerId: "openrouter",
    providerName: "OpenRouter",
    modelId: id,
    displayName: id.split("/").at(-1) ?? id,
    inputPer1M: 1,
    outputPer1M: 4,
    isFree: false,
    contextLength: 200_000,
    supportsTools: true,
    isChinese: false,
    quality: 0.7,
    speed: 0.6,
    keyState: "key",
    vendor: id.split("/")[0] ?? "x",
    createdMs: NOW - 20 * DAY,
    general: 50,
    coding: 50,
    confidence: 1,
    capabilitySource: "measured",
    isNew: false,
    expiresSoon: false,
    superseded: false,
    eligible: true,
    reasoning: true,
    ...over,
  };
}

/** Models that are not in the bundled catalog: a plan built from them is a live plan. */
const LIVE: readonly LiveModelInfo[] = [
  model("zenith/nova-7", { inputPer1M: 2, outputPer1M: 10, general: 62, coding: 60 }),
  model("zenith/nova-7-mini", { inputPer1M: 0.3, outputPer1M: 1.2, general: 45, coding: 44 }),
  model("orbit/lumen-4", { inputPer1M: 0.8, outputPer1M: 3, general: 52, coding: 51 }),
  model("orbit/lumen-4-flash:free", { inputPer1M: 0, outputPer1M: 0, isFree: true, general: 35, coding: 33 }),
  model("delta/quill-2:free", { inputPer1M: 0, outputPer1M: 0, isFree: true, general: 30, coding: 31 }),
];
const LIVE_REFS = new Set(LIVE.map((m) => m.ref));

function runtime(): TargetContext {
  const config = userConfigSchema.parse({ token: "fv-local-12345678901234567890" });
  return {
    catalog: mergeCustomProviders(catalog, config),
    config,
    keys: { OPENROUTER_API_KEY: { value: "sk-or-v1-demo", source: "env" as const } },
  };
}

interface Log {
  readonly committed: string[];
  readonly calls: string[];
  readonly sent: ChatRequest[];
}

/** Answers each picker with the next scripted value (by option value). */
async function fakeApp(script: readonly unknown[], options: { readonly line?: string; readonly state?: Partial<AppState>; readonly planner?: (candidate: string | undefined) => string | undefined } = {}): Promise<{ app: PlanUsageApp; log: Log }> {
  const log: Log = { committed: [], calls: [], sent: [] };
  const answers = [...script];
  const transport: Transport = {
    send: (request: ChatRequest): AsyncIterable<ChatEvent> => {
      log.sent.push(request);
      return (async function* () { /* no reply: the data plan stands */ })();
    },
  };
  const ctx = runtime();
  const state = await updateAppState((current) => ({ ...current, ...options.state }));
  const app: PlanUsageApp = {
    state,
    liveModels: LIVE,
    writer: undefined,
    view: () => viewContext(100, "es"),
    commit: (...rows: readonly SafeText[]) => { log.committed.push(...plain(rows)); },
    chooseModel: async (ref: string) => { log.calls.push(`model ${ref}`); },
    setEffort: async (effort) => { log.calls.push(`effort ${effort}`); },
    setBudget: async (budget) => { log.calls.push(`budget ${budget ?? "none"}`); },
    open: async () => { log.calls.push("open"); },
    activity: async <T>(run: (signal: AbortSignal) => Promise<T>): Promise<T> => run(new AbortController().signal),
    session: { history: () => [] },
    plannerModel: options.planner ?? ((candidate) => candidate),
    gateway: { runtime: () => ctx, localInfo: () => undefined, transport },
    screen: {
      choose: async <T>(prompt: ChoicePrompt<T>): Promise<T> => {
        const wanted = answers.shift();
        const row = prompt.options.find((option) => option.value === wanted);
        return row ? row.value : prompt.cancelValue;
      },
      readLine: async () => options.line,
    },
  };
  return { app, log };
}

let cleanup: () => Promise<void> = async () => undefined;
beforeEach(async () => { cleanup = (await useTempHome()).cleanup; });
afterEach(async () => { await cleanup(); });

describe("/plan-uso quick plan", () => {
  it("builds the team from the live models, not the bundled lists, and applies it to the session", async () => {
    const { app, log } = await fakeApp(["quick", true]);
    await usagePlanCommand(app, "");
    const card = log.committed.join("\n");
    expect(card).toContain("nova-7");
    const roles = Object.values(app.state.roleModels).filter((ref): ref is string => ref !== undefined);
    expect(roles.length).toBeGreaterThan(0);
    for (const ref of roles) expect(LIVE_REFS.has(ref)).toBe(true);
    const coder = app.state.roleModels.coder;
    expect(coder && LIVE_REFS.has(coder)).toBe(true);
    expect(log.calls).toContain(`model ${coder}`);
    // "Zero wait": the quick plan never asks a model.
    expect(log.sent).toEqual([]);
  });

  it("keeps the saved priority strategy", async () => {
    const { app } = await fakeApp(["quick", true], { state: { tierPreference: "free-first" } });
    await usagePlanCommand(app, "");
    expect(app.state.tierPreference).toBe("free-first");
  });

  it.each<[TierPreference, number]>([["best-quality", 3], ["balanced", 0], ["best-quality", 0]])("keeps the saved strategy %s with a cap of $%s", async (tierPreference, budgetUsd) => {
    const { app } = await fakeApp(["quick", true], { state: { tierPreference, budgetUsd } });
    await usagePlanCommand(app, "");
    expect(app.state.tierPreference).toBe(tierPreference);
  });

  it("Enter on the confirm keeps everything as it was", async () => {
    const { app, log } = await fakeApp(["quick"]);
    await usagePlanCommand(app, "");
    expect(app.state.roleModels).toEqual({});
    expect(log.calls).toEqual([]);
  });

  it("the quick plan's card is titled as a quick plan, not a custom one (v0.4 orch a5#10)", async () => {
    const { app, log } = await fakeApp(["quick"]);
    await usagePlanCommand(app, "");
    const card = log.committed.join("\n");
    expect(card).toMatch(/Plan rápido \(|Quick plan \(/u);
    expect(card).not.toMatch(/Plan a medida \(|Custom plan \(/u);
  });

  it("a cancelled plan says so instead of ending in silence (v0.4 orch a5#10)", async () => {
    const { app, log } = await fakeApp(["quick"]);
    await usagePlanCommand(app, "");
    expect(log.committed.at(-1)).toMatch(/^(Plan no aplicado\. Tus roles siguen igual\.|Plan not applied\. Your roles are unchanged\.)$/u);
  });

  it.each<TierPreference>(["balanced", "free-first", "best-quality"])("the default prompt for %s round-trips through the planner's parser", (preference) => {
    expect(parseBudgetHints(quickPlanPrompt(preference)).preference).toBe(preference);
    expect(parseBudgetHints(quickPlanPrompt(preference, 12.5)).budgetUsd).toBe(12.5);
    expect(parseBudgetHints(quickPlanPrompt(preference)).budgetUsd).toBeUndefined();
  });
});

describe("/plan-uso apply sets the budget", () => {
  it("caps the session with the plan's budget", async () => {
    const { app, log } = await fakeApp([true]);
    await usagePlanCommand(app, "programar toda la tarde con los mejores resultados y gastar menos de 20$");
    expect(log.calls).toContain("budget 20");
  });

  it("keeps an existing cap when the plan has no budget", async () => {
    const { app, log } = await fakeApp([true], { state: { budgetUsd: 15 } });
    await usagePlanCommand(app, "programar toda la tarde con los mejores resultados");
    expect(log.calls.some((call) => call.startsWith("budget"))).toBe(false);
    expect((await readAppState()).budgetUsd).toBe(15);
  });
});

describe("/plan-uso planner privacy (§0.2-6)", () => {
  it("a custom plan asks the planner model the session's privacy chose, not the plan's own advisor", async () => {
    const asked: (string | undefined)[] = [];
    const { app, log } = await fakeApp([false], { planner: (candidate) => { asked.push(candidate); return "freevibe/agent-private"; } });
    await usagePlanCommand(app, "programar toda la tarde con los mejores resultados");
    expect(asked).toHaveLength(1);
    expect(log.sent.map((request) => request.model)).toEqual(["freevibe/agent-private"]);
  });
});
