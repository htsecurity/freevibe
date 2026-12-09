import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AgentRole, RoleAssignments } from "../src/agent/orchestrator/roles.js";
import { updateAppState } from "../src/app/app-state.js";
import { rolesCommand, type RolesApp } from "../src/app/commands/roles.js";
import { setLang } from "../src/lib/lang.js";
import type { SafeText } from "../src/lib/safe-text.js";
import type { LiveModelInfo } from "../src/providers/live-catalog.js";
import type { ChoicePrompt } from "../src/tui/screen.js";
import type { SearchChoicePrompt } from "../src/tui/search-select.js";
import type { Runtime } from "../src/lib/runtime.js";
import { catalog, NOW, plain, renderPrompt, viewContext } from "./app-views-fixtures.js";
import { testConfig } from "./helpers/fixtures.js";
import { useTempHome } from "./helpers/catalog-files.js";

const DAY = 86_400_000;

function model(id: string, over: Partial<LiveModelInfo> = {}): LiveModelInfo {
  return {
    ref: `openrouter/${id}`, providerId: "openrouter", providerName: "OpenRouter", modelId: id, displayName: id,
    inputPer1M: 1, outputPer1M: 4, isFree: false, contextLength: 200_000, supportsTools: true, isChinese: false,
    quality: 0.7, speed: 0.6, keyState: "key", vendor: id.split("/")[0] ?? "x", createdMs: NOW - 20 * DAY,
    general: 50, coding: 50, confidence: 1, capabilitySource: "measured", isNew: false, expiresSoon: false,
    superseded: false, eligible: true, reasoning: true, ...over,
  };
}

const LIVE: readonly LiveModelInfo[] = [
  model("zenith/nova-7", { inputPer1M: 2, outputPer1M: 10 }),
  model("orbit/lumen-4-flash:free", { inputPer1M: 0, outputPer1M: 0, isFree: true }),
];

/** What automatic selection picks; the app's real resolver prefers an explicit role model. */
const AUTO: Required<RoleAssignments> = {
  architect: "openrouter/zenith/nova-7",
  coder: "openrouter/zenith/nova-7",
  advisor: "openrouter/orbit/lumen-4-flash:free",
  worker: "openrouter/orbit/lumen-4-flash:free",
  reviewer: "openrouter/orbit/lumen-4-flash:free",
};

interface Log {
  readonly committed: string[];
  readonly calls: string[];
  readonly prompts: ChoicePrompt<unknown>[];
  /** Whether each chooseModel call pinned the model to the project. */
  readonly pins: boolean[];
}

const runtime: Runtime = { catalog, config: testConfig(), keys: {} };

async function fakeApp(script: readonly unknown[], search?: string | undefined, sessionModel = "openrouter/orbit/lumen-4-flash:free"): Promise<{ app: RolesApp; log: Log }> {
  const log: Log = { committed: [], calls: [], prompts: [], pins: [] };
  const answers = [...script];
  const state = await updateAppState((current) => current);
  let current = sessionModel;
  const app: RolesApp = {
    state,
    writer: undefined,
    view: () => viewContext(100, "es"),
    commit: (...rows: readonly SafeText[]) => { log.committed.push(...plain(rows)); },
    chooseModel: async (ref: string, options?: { readonly pin?: boolean }) => {
      log.calls.push(`model ${ref}`);
      log.pins.push(options?.pin !== false);
      current = ref;
    },
    gateway: { runtime: () => runtime },
    discoverModels: async () => LIVE,
    roleAssignments: () => ({ ...AUTO, ...Object.fromEntries(Object.entries(app.state.roleModels).filter(([, ref]) => ref)) }),
    resolveRole: (role: AgentRole) => app.state.roleModels[role] ?? AUTO[role],
    startCoder: () => app.state.roleModels.coder ?? AUTO.coder,
    open: async () => { log.calls.push("open"); },
    session: { history: () => [], model: () => current },
    screen: {
      choose: async <T>(prompt: ChoicePrompt<T>): Promise<T> => {
        log.prompts.push(prompt as ChoicePrompt<unknown>);
        const wanted = answers.shift();
        const row = prompt.options.find((option) => option.value === wanted);
        return row ? row.value : prompt.cancelValue;
      },
      ...(search !== undefined
        ? { searchChoose: async <T>(prompt: SearchChoicePrompt<T>): Promise<T> => prompt.items.find((item) => item.value === search)?.value ?? prompt.cancelValue }
        : {}),
    },
  };
  return { app, log };
}

let cleanup: () => Promise<void> = async () => undefined;
beforeEach(async () => { setLang("es"); cleanup = (await useTempHome()).cleanup; });
afterEach(async () => { await cleanup(); });

describe("/roles picker text", () => {
  it("shows free models as free (no per-million unit) and the strategy in Spanish", async () => {
    const { app, log } = await fakeApp([]);
    await rolesCommand(app, "");
    const prompt = log.prompts[0];
    expect(prompt).toBeDefined();
    if (!prompt) return;
    const text = plain(renderPrompt(prompt, viewContext(140, "es"))).join("\n");
    expect(text).toContain("gratis");
    expect(text).not.toContain("gratis/1M");
    expect(text).toContain("$2/$10/1M");
    expect(text).toContain("Equilibrado");
    expect(text).not.toMatch(/\bbalanced\b/u);
  });

  it("confirms a strategy change with its Spanish name", async () => {
    const { app, log } = await fakeApp(["tier", "free-first"]);
    await rolesCommand(app, "");
    expect(app.state.tierPreference).toBe("free-first");
    expect(log.committed).toContain("Prioridad cambiada a Gratis primero.");
  });
});

describe("/roles keeps the session model on the coder role", () => {
  it("a typed coder change switches the session model", async () => {
    const { app, log } = await fakeApp([]);
    await rolesCommand(app, "coder openrouter/orbit/lumen-4-flash:free");
    expect(log.calls.at(-1)).toBe("model openrouter/orbit/lumen-4-flash:free");
  });

  it("a typed coder reset to auto switches back to the automatic coder (after its price card)", async () => {
    const { app, log } = await fakeApp(["activate"]);
    app.state = await updateAppState((s) => ({ ...s, roleModels: { coder: "openrouter/orbit/lumen-4-flash:free" } }));
    await rolesCommand(app, "coder auto");
    expect(log.calls.at(-1)).toBe(`model ${AUTO.coder}`);
  });

  it("resetting every role switches the session model to the automatic coder (after its price card)", async () => {
    const { app, log } = await fakeApp(["activate"]);
    app.state = await updateAppState((s) => ({ ...s, roleModels: { coder: "openrouter/orbit/lumen-4-flash:free" } }));
    await rolesCommand(app, "reset");
    expect(app.state.roleModels).toEqual({});
    expect(log.calls.at(-1)).toBe(`model ${AUTO.coder}`);
  });

  it("picking Automatic for the coder in the picker switches the session model too (after its price card)", async () => {
    const { app, log } = await fakeApp(["coder", "activate"], "__auto__");
    app.state = await updateAppState((s) => ({ ...s, roleModels: { coder: "openrouter/orbit/lumen-4-flash:free" } }));
    await rolesCommand(app, "");
    expect(log.calls.at(-1)).toBe(`model ${AUTO.coder}`);
  });

  it("changing another role leaves the session model alone", async () => {
    const { app, log } = await fakeApp([]);
    await rolesCommand(app, "worker openrouter/zenith/nova-7");
    expect(log.calls).toEqual(["open"]);
  });
});

describe("/roles never moves a private or local session to the cloud (review)", () => {
  const ROUTES = ["freevibe/agent-private", "freevibe/agent-local"] as const;
  const ARGS = ["reset", "coder auto", "coder openrouter/orbit/lumen-4-flash:free"] as const;

  for (const route of ROUTES) {
    it.each(ARGS)(`${route}: '/roles %s' keeps the session model`, async (arg) => {
      const { app, log } = await fakeApp([], undefined, route);
      await rolesCommand(app, arg);
      expect(log.calls.filter((call) => call.startsWith("model "))).toEqual([]);
      expect(app.session.model()).toBe(route);
      expect(log.committed.join("\n")).toContain("La sesión sigue en");
    });

    it(`${route}: picking a coder in the picker keeps the session model`, async () => {
      const { app, log } = await fakeApp(["coder"], "openrouter/orbit/lumen-4-flash:free", route);
      await rolesCommand(app, "");
      expect(log.calls.filter((call) => call.startsWith("model "))).toEqual([]);
      expect(app.session.model()).toBe(route);
    });
  }
});

describe("/roles automatic coder does not pin the model to the project (review)", () => {
  it("reset switches the session without pinning, so later automatic picks still apply", async () => {
    const { app, log } = await fakeApp(["activate"], undefined, "openrouter/some/other-model");
    app.state = await updateAppState((s) => ({ ...s, roleModels: { coder: "openrouter/orbit/lumen-4-flash:free" } }));
    await rolesCommand(app, "reset");
    expect(log.calls.at(-1)).toBe(`model ${AUTO.coder}`);
    expect(log.pins.at(-1)).toBe(false);
  });

  it("a coder the user names is pinned as before", async () => {
    const { app, log } = await fakeApp([]);
    await rolesCommand(app, "coder openrouter/zenith/free-coder:free");
    expect(log.pins.at(-1)).toBe(true);
  });
});

describe("/roles asks before switching the session to a paid model (review)", () => {
  const PAID = "openrouter/zenith/nova-7";
  const cardTitles = (log: Log): string[] => log.prompts.map((prompt) => plain([prompt.title])[0] ?? "");

  it("a typed paid coder shows the price card; Cancel changes nothing", async () => {
    const { app, log } = await fakeApp([]);
    await rolesCommand(app, `coder ${PAID}`);
    expect(cardTitles(log)).toEqual(["¿Usar zenith/nova-7 con saldo de pago?"]);
    expect(log.calls.filter((call) => call.startsWith("model "))).toEqual([]);
    expect(app.state.roleModels.coder).toBeUndefined();
  });

  it("a typed paid coder switches after Activate", async () => {
    const { app, log } = await fakeApp(["activate"]);
    await rolesCommand(app, `coder ${PAID}`);
    expect(log.calls.at(-1)).toBe(`model ${PAID}`);
    expect(app.state.roleModels.coder).toBe(PAID);
  });

  it("a paid coder picked in the picker shows the price card too", async () => {
    const { app, log } = await fakeApp(["coder"], PAID);
    await rolesCommand(app, "");
    expect(cardTitles(log).at(-1)).toBe("¿Usar zenith/nova-7 con saldo de pago?");
    expect(log.calls.filter((call) => call.startsWith("model "))).toEqual([]);
    expect(app.state.roleModels.coder).toBeUndefined();
  });

  it("a coder the live list does not show gets the unknown-price card, never treated as free", async () => {
    const { app, log } = await fakeApp([]);
    await rolesCommand(app, "coder openrouter/mystery/model-x");
    expect(cardTitles(log)).toEqual(["¿Usar mystery/model-x? No sé su precio"]);
    expect(log.calls.filter((call) => call.startsWith("model "))).toEqual([]);
  });

  it("a free coder needs no card", async () => {
    const { app, log } = await fakeApp([], undefined, PAID);
    await rolesCommand(app, "coder openrouter/orbit/lumen-4-flash:free");
    expect(log.prompts).toEqual([]);
    expect(log.calls.at(-1)).toBe("model openrouter/orbit/lumen-4-flash:free");
  });

  it("reset to an automatic paid coder asks first; Cancel keeps the session model", async () => {
    const { app, log } = await fakeApp([]);
    app.state = await updateAppState((s) => ({ ...s, roleModels: { coder: "openrouter/orbit/lumen-4-flash:free" } }));
    await rolesCommand(app, "reset");
    expect(cardTitles(log)).toEqual(["¿Usar zenith/nova-7 con saldo de pago?"]);
    expect(app.session.model()).toBe("openrouter/orbit/lumen-4-flash:free");
    expect(log.committed.join("\n")).toContain("La sesión sigue en");
  });
});
