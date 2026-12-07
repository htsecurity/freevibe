/**
 * A4 item 2: one spend counter for the whole app run. A reopened session keeps counting, subtask and
 * advisor requests are billed and checked against the ceiling, and /estadisticas reads the same total.
 * Scripted transports only: no network, no model calls.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHostExecutor } from "../src/agent/exec/host-executor.js";
import { createSpendMeter } from "../src/agent/spend.js";
import { SessionStatsTracker } from "../src/agent/stats.js";
import { subtaskChildRunner } from "../src/agent/subtask-child.js";
import { createAskAdvisorTool } from "../src/agent/tools/advisor.js";
import { createSessionToolContext } from "../src/agent/tools/index.js";
import { createRunSubtaskTool } from "../src/agent/tools/subtask.js";
import type { ChatRequest, ToolContext } from "../src/agent/types.js";
import {
  hostSession, recordingHost, recordingRunner, scriptedTransport, TEST_SHELL, textAnswer, toolAnswer, toolResults, type ScriptAnswer,
} from "./helpers/agent-fixtures.js";
import { createTempProject, type TempProject } from "./helpers/temp-project.js";

let project: TempProject;
beforeEach(async () => {
  project = await createTempProject({ "src/a.ts": "export const a = 1;\n" });
});
afterEach(async () => {
  await project.cleanup();
});

const signal = (): AbortSignal => new AbortController().signal;
const PAID = "alpha/paid";

describe("one spend counter across reopened sessions", () => {
  it("a reopened session starts from what was already spent and stops at the ceiling", async () => {
    const meter = createSpendMeter(0.5);
    const first = await hostSession(project.root, scriptedTransport([textAnswer("alpha", "uno")]), recordingHost(), { model: PAID, spend: meter, costOf: () => 0.6 });
    await first.runTurn("uno", signal());
    first.close();
    const transport = scriptedTransport([textAnswer("alpha", "dos")]);
    const reopened = await hostSession(project.root, transport, recordingHost(), { model: PAID, spend: meter, costOf: () => 0.6 });
    expect(reopened.spentUsd()).toBeCloseTo(0.6, 5);
    expect((await reopened.runTurn("dos", signal())).stoppedBy).toBe("budget");
    expect(transport.requests()).toHaveLength(0);
  });

  it("setBudget on a session changes the shared ceiling", async () => {
    const meter = createSpendMeter();
    const session = await hostSession(project.root, scriptedTransport([]), recordingHost(), { spend: meter });
    session.setBudget(3);
    expect(meter.limit()).toBe(3);
    expect(session.budget()).toBe(3);
  });
});

describe("subtasks bill the same counter", () => {
  it("a costly subtask makes the parent stop at the ceiling", async () => {
    const meter = createSpendMeter(0.5);
    const costOf = (): number => 0.4;
    const executor = await createHostExecutor({ root: project.root, shell: TEST_SHELL, providerEnvNames: [], secretValues: [], runner: recordingRunner().run });
    // Request 1 ($0.40): the parent delegates. Request 2 ($0.40): the child explores, which crosses the
    // $0.50 ceiling, so neither the child's next request nor the parent's is sent.
    const transport = scriptedTransport([
      toolAnswer("alpha", [{ name: "run_subtask", args: { role: "explore", task: "map the repo" } }]),
      toolAnswer("alpha", [{ name: "list_files", args: { path: "." } }]),
      textAnswer("alpha", "The repo has src/a.ts."),
      textAnswer("alpha", "should not be sent"),
    ]);
    const runChild = subtaskChildRunner({
      executor, transport, upstream: transport.feed, globalSecrets: [], lang: "en", shell: TEST_SHELL,
      askPermission: async () => ({ kind: "allow" }), spend: meter, costOf,
    });
    const tool = createRunSubtaskTool({ resolveModel: () => PAID, runChild, emit: () => undefined });
    const parent = await hostSession(project.root, transport, recordingHost(), { model: PAID, spend: meter, costOf, extraTools: [tool] });
    const summary = await parent.runTurn("look around", signal());
    expect(summary.stoppedBy).toBe("budget");
    expect(transport.requests()).toHaveLength(2);
    expect(meter.spent()).toBeCloseTo(0.8, 5);
    expect(toolResults(parent).join("\n")).toContain("finished (budget)");
  });
});

function toolContext(): ToolContext {
  return createSessionToolContext(
    { kind: "host", root: project.root, shellLabel: "/bin/bash", run: async () => ({ kind: "ran", result: { exitCode: 0, timedOut: false, interrupted: false, output: "", droppedBytes: 0, ms: 1 } }) },
    { redactor: { redact: (t) => t, redactCommandOutput: (t) => t, longestSecret: 0 }, signal: () => signal(), mode: () => "ask", outBudgetChars: () => 8_000, onOutputLine: () => undefined },
    project.root,
  );
}

describe("the advisor bills the same counter", () => {
  it("ask_advisor adds its cost and is refused once the ceiling is reached", async () => {
    const meter = createSpendMeter(0.01);
    const transport = scriptedTransport([textAnswer("adv", "Use a map."), textAnswer("adv", "never")]);
    const tool = createAskAdvisorTool({ transport, resolveModel: () => "adv/paid", billing: { meter, costOf: () => 0.05 } });
    const first = await tool.execute({ question: "map or object?" }, toolContext());
    expect(first.ok).toBe(true);
    expect(meter.spent()).toBeCloseTo(0.05, 5);
    const second = await tool.execute({ question: "and now?" }, toolContext());
    expect(second.ok).toBe(false);
    expect(second.content).toContain("cost cap");
    expect(transport.requests()).toHaveLength(1);
  });

  it("a free advisor still answers over the ceiling", async () => {
    const meter = createSpendMeter(0);
    const transport = scriptedTransport([textAnswer("adv", "Use a map.")]);
    const tool = createAskAdvisorTool({ transport, resolveModel: () => "adv/free", billing: { meter, costOf: () => 0 } });
    expect((await tool.execute({ question: "map or object?" }, toolContext())).ok).toBe(true);
  });

  it("the loop advisor's consult is billed to the session counter", async () => {
    let builds = 0;
    const commands = ["npm run build", "npx vite build", "npm exec vite build"];
    const transport = scriptedTransport([], (request: ChatRequest): ScriptAnswer => {
      if (request.tools === undefined) return textAnswer("adv", "Read the config first.");
      const command = commands[builds];
      builds += 1;
      return command === undefined ? textAnswer("or", "Fixed.") : toolAnswer("or", [{ name: "run_command", args: { command } }]);
    });
    const runner = {
      ...recordingRunner(),
      run: async () => ({ exitCode: 1, timedOut: false, interrupted: false, output: "ERROR: Decorators are not valid here\n", droppedBytes: 0, ms: 1 }),
    };
    const meter = createSpendMeter();
    const priced: string[] = [];
    const session = await hostSession(project.root, transport, recordingHost(), {
      model: "or/main", runner, spend: meter, advisorModels: () => ["adv/one"],
      // The 1-in/1-out call is a free-or-paid probe (spend.ts isFreeRequest), not a billed answer.
      costOf: (usage) => { if (usage.promptTokens + usage.completionTokens > 2) priced.push(`${usage.provider}/${usage.model}`); return 0.01; },
    });
    await session.runTurn("make it compile", signal());
    expect(priced).toContain("adv/adv-model");
    expect(meter.spent()).toBeCloseTo(0.01 * priced.length, 5);
  });
});

describe("/estadisticas reads the same counter", () => {
  it("the snapshot total is the spend source when one is given", () => {
    const meter = createSpendMeter();
    meter.add(1.25);
    const stats = new SessionStatsTracker(0, () => meter.spent());
    expect(stats.snapshot({ now: 10, effort: "medium" }).totalCostUsd).toBeCloseTo(1.25, 5);
  });
});
