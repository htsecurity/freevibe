import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildCustomPlan } from "../src/agent/orchestrator/custom-planner.js";
import type { AgentRole, RoleAssignments } from "../src/agent/orchestrator/roles.js";
import { SessionStatsTracker } from "../src/agent/stats.js";
import { updateAppState } from "../src/app/app-state.js";
import { rolesCommand, type RolesApp } from "../src/app/commands/roles.js";
import { planCardLines } from "../src/app/views/plan-card.js";
import { statsPanelLines } from "../src/app/views/stats-panel.js";
import { welcomeLines } from "../src/app/views/welcome.js";
import { userConfigSchema } from "../src/lib/config.js";
import { setLang } from "../src/lib/lang.js";
import { mergeCustomProviders, type Runtime } from "../src/lib/runtime.js";
import type { SafeText } from "../src/lib/safe-text.js";
import type { LiveModelInfo } from "../src/providers/live-catalog.js";
import type { ChoicePrompt } from "../src/tui/screen.js";
import type { SearchChoicePrompt } from "../src/tui/search-select.js";
import { catalog, NOW, plain, renderPrompt, viewContext } from "./app-views-fixtures.js";
import { useTempHome } from "./helpers/catalog-files.js";
import { testConfig } from "./helpers/fixtures.js";

/**
 * Spanish mode never shows the internal role ids or strategy ids. Model names in these fixtures are
 * neutral on purpose, so a match is always a leak in freevibe's own text.
 */
const ENGLISH_IDS = /\b(architect|coder|worker|reviewer|balanced|best-quality|free-first)\b/iu;

const DAY = 86_400_000;

function model(id: string, over: Partial<LiveModelInfo> = {}): LiveModelInfo {
  return {
    ref: `openrouter/${id}`, providerId: "openrouter", providerName: "OpenRouter", modelId: id, displayName: id.split("/").at(-1) ?? id,
    inputPer1M: 1, outputPer1M: 4, isFree: false, contextLength: 200_000, supportsTools: true, isChinese: false,
    quality: 0.7, speed: 0.6, keyState: "key", vendor: id.split("/")[0] ?? "x", createdMs: NOW - 20 * DAY,
    general: 50, coding: 50, confidence: 1, capabilitySource: "measured", isNew: false, expiresSoon: false,
    superseded: false, eligible: true, reasoning: true, ...over,
  };
}

const LIVE: readonly LiveModelInfo[] = [
  model("zenith/nova-7", { inputPer1M: 2, outputPer1M: 10, general: 62, coding: 60 }),
  model("zenith/nova-7-mini", { inputPer1M: 0.3, outputPer1M: 1.2, general: 45, coding: 44 }),
  model("orbit/lumen-4", { inputPer1M: 0.8, outputPer1M: 3, general: 52, coding: 51 }),
  model("orbit/lumen-4-flash:free", { inputPer1M: 0, outputPer1M: 0, isFree: true, general: 35, coding: 33 }),
];

const AUTO: Required<RoleAssignments> = {
  architect: "openrouter/zenith/nova-7",
  coder: "openrouter/orbit/lumen-4",
  advisor: "openrouter/orbit/lumen-4-flash:free",
  worker: "openrouter/orbit/lumen-4-flash:free",
  reviewer: "openrouter/zenith/nova-7-mini",
};

function leaks(lines: readonly string[]): string[] {
  return lines.filter((line) => ENGLISH_IDS.test(line));
}

let cleanup: () => Promise<void> = async () => undefined;
beforeEach(async () => { setLang("es"); cleanup = (await useTempHome()).cleanup; });
afterEach(async () => { await cleanup(); });

describe("Spanish mode shows no English role or strategy ids", () => {
  it("in the plan card", async () => {
    const config = userConfigSchema.parse({ token: "fv-local-12345678901234567890" });
    const runtime = { catalog: mergeCustomProviders(catalog, config), config, keys: { OPENROUTER_API_KEY: { value: "sk-or-v1-demo", source: "env" as const } } };
    for (const prompt of ["programar toda la tarde con los mejores resultados < 20$", "solo gratis", "un rato"]) {
      const plan = await buildCustomPlan(runtime, { prompt, lang: "es", liveModels: LIVE, now: NOW });
      const ctx = viewContext(110, "es");
      expect(leaks(plain(planCardLines(plan, ["nova-7"], ctx)))).toEqual([]);
    }
  });

  it("in /roles: the picker, the strategy picker, a role picker and every confirmation", async () => {
    const shown: string[] = [];
    const ctx = viewContext(140, "es");
    const runs: readonly (readonly [string, readonly unknown[]])[] = [
      ["", ["tier", "free-first"]],
      ["", ["coder"]],
      ["", ["worker"]],
      ["coder openrouter/zenith/nova-7", []],
      ["worker openrouter/zenith/nova-7", []],
      ["reset", []],
    ];
    for (const [arg, script] of runs) {
      const answers = [...script];
      const state = await updateAppState((current) => ({ ...current, modelTeam: true }));
      const app: RolesApp = {
        state,
        writer: undefined,
        view: () => ctx,
        commit: (...rows: readonly SafeText[]) => { shown.push(...plain(rows)); },
        chooseModel: async () => undefined,
        discoverModels: async () => LIVE,
        roleAssignments: () => AUTO,
        resolveRole: (role: AgentRole) => AUTO[role],
        startCoder: () => AUTO.coder,
        open: async () => undefined,
        setModelTeam: async () => undefined,
        modelFacts: () => undefined,
        session: { history: () => [], model: () => "openrouter/orbit/lumen-4-flash:free" },
        gateway: { runtime: (): Runtime => ({ catalog, config: testConfig(), keys: {} }) },
        screen: {
          choose: async <T>(prompt: ChoicePrompt<T>): Promise<T> => {
            shown.push(...plain(renderPrompt(prompt, ctx)));
            const wanted = answers.shift();
            return prompt.options.find((option) => option.value === wanted)?.value ?? prompt.cancelValue;
          },
          searchChoose: async <T>(prompt: SearchChoicePrompt<T>): Promise<T> => {
            shown.push(...plain([prompt.title, ...(prompt.placeholder ? [prompt.placeholder] : [])]));
            return prompt.items.find((item) => item.value === "__auto__")?.value ?? prompt.cancelValue;
          },
        },
      };
      await rolesCommand(app, arg);
    }
    expect(shown.length).toBeGreaterThan(20);
    expect(leaks(shown)).toEqual([]);
  });

  it("in /stats", () => {
    const tracker = new SessionStatsTracker(1_000);
    const base = { provider: "openrouter", promptTokens: 1_000, completionTokens: 200, estimated: false, latencyMs: 800 } as const;
    tracker.recordRequest({ ...base, model: "orbit/lumen-4", role: "coder" });
    tracker.recordRequest({ ...base, model: "orbit/lumen-4-flash:free", role: "advisor" });
    tracker.recordRequest({ ...base, model: "zenith/nova-7-mini", role: "subtask" });
    tracker.recordRequest({ ...base, model: "zenith/nova-7", role: "planner" });
    const snap = tracker.snapshot({ now: 61_000, effort: "high", budgetUsd: 20 });
    for (const width of [60, 100]) {
      expect(leaks(plain(statsPanelLines(snap, viewContext(width, "es"))))).toEqual([]);
    }
  });

  it("on the welcome screen", () => {
    const lines = welcomeLines({
      version: "0.1.0", folder: "~/p", git: true, mode: "auto", model: AUTO.coder, ready: [{ name: "OpenRouter", keyless: false }], instructions: [],
      roles: { advisor: AUTO.advisor, worker: AUTO.worker, architect: AUTO.architect }, effort: "high", budgetUsd: 20, sandbox: "online",
    }, viewContext(110, "es"));
    expect(leaks(plain(lines))).toEqual([]);
  });
});
