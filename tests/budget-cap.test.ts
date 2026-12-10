/**
 * A4 item 1: `/maxcost off|quitar…` removes the cap, `/maxcost 0` means free models only, a cap never blocks a free request, and
 * `/goal borrar|off` clears the saved goal. No network: scripted transport and a stub app.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isGoalClear, parseMaxcostArg } from "../src/lib/objective.js";
import { goalCmd, maxcostCmd, type BudgetCommandApp } from "../src/app/commands/index.js";
import type { AppState } from "../src/app/app-state.js";
import type { GoalResult } from "../src/agent/service/spending-control.js";
import { setLang } from "../src/lib/lang.js";
import type { SafeText } from "../src/lib/safe-text.js";
import { createTheme } from "../src/tui/theme.js";
import { hostSession, recordingHost, scriptedTransport, textAnswer } from "./helpers/agent-fixtures.js";
import { createTempProject, type TempProject } from "./helpers/temp-project.js";

const signal = (): AbortSignal => new AbortController().signal;

describe("a cost cap never blocks a free request", () => {
  let project: TempProject;
  beforeEach(async () => {
    project = await createTempProject({ "a.ts": "export const a = 1;\n" });
  });
  afterEach(async () => {
    await project.cleanup();
  });

  it("sends a prompt to a free model under a $0 cap", async () => {
    const transport = scriptedTransport([textAnswer("kilo", "hola")]);
    const session = await hostSession(project.root, transport, recordingHost(), { model: "kilo/free-model", budgetUsd: 0, costOf: () => 0 });
    const summary = await session.runTurn("hola", signal());
    expect(summary.stoppedBy).toBe("done");
    expect(transport.requests()).toHaveLength(1);
  });

  it("sends a prompt to an alias whose targets are all free even when the price table prices the alias", async () => {
    const transport = scriptedTransport([textAnswer("kilo", "hola")]);
    const session = await hostSession(project.root, transport, recordingHost(), {
      budgetUsd: 0,
      costOf: () => 0.001,
      freeModel: (model) => model === "freevibe/agent",
    });
    const summary = await session.runTurn("hola", signal());
    expect(summary.stoppedBy).toBe("done");
    expect(transport.requests()).toHaveLength(1);
  });

  it("under a reached cap a free model with a paid fallback is sent alone, without the paid link", async () => {
    const transport = scriptedTransport([textAnswer("kilo", "hola")]);
    const registered: (readonly string[])[] = [];
    const route = {
      chain: (model: string) => [model, "kilo/other-free", "alpha/paid-architect"],
      register: (models: readonly string[]) => { registered.push(models); return "freevibe/session-test"; },
      release: () => undefined,
    };
    const costOf = ({ provider }: { readonly provider: string }): number => (provider === "kilo" ? 0 : 0.1);
    const session = await hostSession(project.root, transport, recordingHost(), { model: "kilo/free-model", budgetUsd: 0, costOf, route });
    const summary = await session.runTurn("hola", signal());
    expect(summary.stoppedBy).toBe("done");
    expect(registered).toEqual([["kilo/free-model", "kilo/other-free"]]);
    expect(transport.requests()[0]?.model).toBe("freevibe/session-test");
  });

  it("under a reached cap a paid head model still stops even with a free fallback", async () => {
    const transport = scriptedTransport([textAnswer("alpha", "hola")]);
    const route = { chain: (model: string) => [model, "kilo/free"], register: () => "freevibe/session-test", release: () => undefined };
    const costOf = ({ provider }: { readonly provider: string }): number => (provider === "kilo" ? 0 : 0.1);
    const session = await hostSession(project.root, transport, recordingHost(), { model: "alpha/paid", budgetUsd: 0, costOf, route });
    expect((await session.runTurn("hola", signal())).stoppedBy).toBe("budget");
    expect(transport.requests()).toHaveLength(0);
  });

  it("still stops a paid model once the cap is spent", async () => {
    const transport = scriptedTransport([textAnswer("alpha", "hola")]);
    const session = await hostSession(project.root, transport, recordingHost(), { model: "alpha/paid", budgetUsd: 0, costOf: () => 0.1, freeModel: () => false });
    const summary = await session.runTurn("hola", signal());
    expect(summary.stoppedBy).toBe("budget");
    expect(transport.requests()).toHaveLength(0);
  });
});

describe("/maxcost and /goal arguments", () => {
  it("reads every clear word as removing the cap", () => {
    for (const word of ["off", "OFF", "quitar", "ninguno", "no", "sin", "none", "clear"]) {
      expect(parseMaxcostArg(word)).toEqual({ kind: "clear" });
    }
  });

  it("reads a literal 0 as a $0 ceiling (free models only), not as removing the cap", () => {
    for (const word of ["0", "0.00", "$0", "0$"]) expect(parseMaxcostArg(word)).toEqual({ kind: "set", usd: 0 });
  });

  it("reads a ceiling, an empty argument and nonsense", () => {
    expect(parseMaxcostArg("20$")).toEqual({ kind: "set", usd: 20 });
    expect(parseMaxcostArg("  ")).toEqual({ kind: "show" });
    expect(parseMaxcostArg("sin tope ya")).toEqual({ kind: "error" });
  });

  it("knows the goal clear words and nothing else", () => {
    for (const word of ["borrar", "off", "Borrar", "clear", "quitar"]) expect(isGoalClear(word)).toBe(true);
    expect(isGoalClear("borrar el fichero viejo")).toBe(false);
  });
});

interface StubApp {
  readonly app: BudgetCommandApp;
  readonly lines: () => readonly string[];
  readonly budgets: () => readonly (number | undefined)[];
  readonly goals: () => readonly (string | undefined)[];
  readonly turns: () => readonly string[];
}

/** The parts of AppController the /goal and /maxcost handlers use. */
function stubApp(state: Partial<AppState>, meterLimit?: () => number | undefined, goalResult?: GoalResult): StubApp {
  let lines: readonly string[] = [];
  let budgets: readonly (number | undefined)[] = [];
  let goals: readonly (string | undefined)[] = [];
  let turns: readonly string[] = [];
  const theme = createTheme({ color: false, ascii: false });
  const stub: { state: BudgetCommandApp["state"] } & Omit<BudgetCommandApp, "state"> = {
    state: { effort: "medium", ...state },
    session: { spentUsd: () => 0 },
    spend: { limit: () => (meterLimit ? meterLimit() : stub.state.budgetUsd) },
    commit: (...rows: readonly SafeText[]) => { lines = [...lines, ...rows.map(String)]; },
    view: () => ({ theme, width: 100, now: 0, timeZone: "UTC" }),
    setBudget: async (usd: number | undefined) => { budgets = [...budgets, usd]; stub.state = { ...stub.state, budgetUsd: usd }; },
    setGoal: async (goal: string | undefined): Promise<GoalResult> => {
      if (goalResult?.status === "refused") return goalResult;
      goals = [...goals, goal];
      stub.state = { ...stub.state, goal };
      return { status: "applied", ...(goal !== undefined ? { goal } : {}), started: false };
    },
    resolveRole: () => undefined,
    turn: async (text: string) => { turns = [...turns, text]; },
  };
  return { app: stub, lines: () => lines, budgets: () => budgets, goals: () => goals, turns: () => turns };
}

describe("/maxcost and /goal handlers", () => {
  beforeEach(() => setLang("es"));
  afterEach(() => setLang("en"));

  it("/maxcost 0 keeps a $0 ceiling and says it means free models only", async () => {
    const stub = stubApp({ budgetUsd: 3 });
    await maxcostCmd(stub.app, "0");
    expect(stub.budgets()).toEqual([0]);
    expect(stub.lines().join("\n")).toContain("Solo modelos gratis");
    expect(stub.lines().join("\n")).not.toContain("Tope eliminado");
  });

  it("the status of a $0 ceiling says free models only and how to remove it", async () => {
    const stub = stubApp({ budgetUsd: 0 });
    await maxcostCmd(stub.app, "");
    expect(stub.lines().join("\n")).toContain("Solo modelos gratis");
    expect(stub.lines().join("\n")).toContain("/presupuesto off");
    expect(stub.lines().join("\n")).not.toContain("$0.00");
  });

  it("the status reads the meter's ceiling, not the saved state", async () => {
    const stub = stubApp({ budgetUsd: 5 }, () => undefined);
    await maxcostCmd(stub.app, "");
    expect(stub.lines().join("\n")).toContain("Sin tope de gasto");
    await goalCmd(stub.app, "");
    expect(stub.lines().join("\n")).not.toContain("Tope de gasto de la sesión");
  });

  it("/maxcost off removes the cap and the status line hints /maxcost off", async () => {
    const stub = stubApp({ budgetUsd: 5 });
    await maxcostCmd(stub.app, "");
    expect(stub.lines().join("\n")).toContain("/presupuesto off");
    expect(stub.lines().join("\n")).not.toContain("/maxcost 0");
    await maxcostCmd(stub.app, "quitar");
    expect(stub.budgets()).toEqual([undefined]);
  });

  it("/goal X /maxcost 0 starts the goal on free models only", async () => {
    const stub = stubApp({ budgetUsd: 3 });
    await goalCmd(stub.app, "arregla el login /maxcost 0");
    expect(stub.budgets()).toEqual([0]);
    expect(stub.lines().join("\n")).toContain("solo modelos gratis");
    expect(stub.goals()).toEqual(["arregla el login"]);
    expect(stub.turns()).toEqual(["arregla el login"]);
  });

  it("/goal borrar clears the saved goal and starts nothing", async () => {
    const stub = stubApp({ goal: "terminar el juego" });
    await goalCmd(stub.app, "borrar");
    expect(stub.goals()).toEqual([undefined]);
    expect(stub.turns()).toEqual([]);
    expect(stub.lines().join("\n")).toContain("Objetivo borrado");
  });

  it("S7-R1-09: a goal the service refuses (over 2,000 characters) is not announced and starts no turn", async () => {
    const stub = stubApp({}, undefined, { status: "refused", code: "invalid-goal" });
    await goalCmd(stub.app, "x".repeat(2_001));
    expect(stub.turns()).toEqual([]);
    expect(stub.lines().join("\n")).not.toContain("● Objetivo");
    expect(stub.lines().join("\n")).toContain("2.000 caracteres");
  });
});
