/**
 * v0.4 orch a5#4: the end-of-turn line said "7 requests" while /stats said 14, because the requests the
 * helpers made (subtasks, the advisor) were left out, and they come out of the same free quota. The turn
 * summary now carries them and the line adds them up by role. Scripted transports only: no network.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createAskAdvisorTool } from "../src/agent/tools/advisor.js";
import { createRunSubtaskTool } from "../src/agent/tools/subtask.js";
import type { ChatEvent, Tool, Transport, TurnSummary } from "../src/agent/types.js";
import { turnSummaryLines } from "../src/app/views/turn.js";
import { plain, viewContext } from "./app-views-fixtures.js";
import { hostSession, recordingHost, scriptedTransport, textAnswer, toolAnswer } from "./helpers/agent-fixtures.js";
import { createTempProject, type TempProject } from "./helpers/temp-project.js";

const advisorTransport: Transport = {
  async *send(): AsyncIterable<ChatEvent> {
    yield { type: "finish", reason: "stop", text: "check the sign", toolCalls: [] };
  },
};

function helpers(): readonly Tool<unknown>[] {
  return [
    createRunSubtaskTool({
      resolveModel: () => "kilo/kilo-auto/free",
      emit: () => undefined,
      runChild: async ({ model }) => ({ ok: true, model, output: "explored", requests: 3 }),
    }),
    createAskAdvisorTool({ transport: advisorTransport, resolveModel: () => "kilo/nvidia/nemotron-3-ultra-550b-a55b:free" }),
  ] as readonly Tool<unknown>[];
}

describe("the turn summary counts the helpers' requests", () => {
  let project: TempProject;
  beforeEach(async () => { project = await createTempProject({ "a.txt": "a\n" }); });
  afterEach(async () => { await project.cleanup(); });

  it("two subtasks and one advisor consult are added by role", async () => {
    const transport = scriptedTransport([
      toolAnswer("kilo", [{ name: "run_subtask", args: { role: "explore", task: "look around" } }]),
      toolAnswer("kilo", [{ name: "ask_advisor", args: { question: "why -1?" } }]),
      toolAnswer("kilo", [{ name: "run_subtask", args: { role: "review", task: "review the diff" } }]),
      textAnswer("kilo", "done"),
    ]);
    const session = await hostSession(project.root, transport, recordingHost(), { extraTools: helpers() });
    const summary = await session.runTurn("fix it", new AbortController().signal);
    session.close();
    expect(summary.requests).toBe(4);
    expect(summary.helperRequests).toEqual({ subtasks: 6, advisor: 1 });
  });

  it("a turn with no helper says nothing about them", async () => {
    const session = await hostSession(project.root, scriptedTransport([textAnswer("kilo", "done")]), recordingHost(), { extraTools: helpers() });
    const summary = await session.runTurn("hi", new AbortController().signal);
    session.close();
    expect(summary.helperRequests).toBeUndefined();
  });
});

describe("the ✓ Done line", () => {
  const base: TurnSummary = { requests: 7, byProvider: { kilo: 7 }, filesChanged: [{ path: "math.js", added: 1, removed: 1 }], commandsRun: 1, ms: 252_000, stoppedBy: "done" };

  it("adds helpers to the total and names each role, in English and Spanish", () => {
    const summary: TurnSummary = { ...base, helperRequests: { subtasks: 7, advisor: 1 } };
    expect(plain(turnSummaryLines(summary, viewContext(120, "en")))[0]).toContain("✓ Done · 15 requests (coder 7 · subtasks 7 · advisor 1) · 1 file (+1 −1) · 1 command");
    expect(plain(turnSummaryLines(summary, viewContext(120, "es")))[0]).toContain("✓ Hecho · 15 peticiones (programador 7 · subtareas 7 · asesor 1) · 1 archivo (+1 −1) · 1 comando");
  });

  it("leaves out a role with no requests, and is unchanged without helpers", () => {
    expect(plain(turnSummaryLines({ ...base, helperRequests: { subtasks: 3, advisor: 0 } }, viewContext(120, "en")))[0]).toContain("10 requests (coder 7 · subtasks 3)");
    expect(plain(turnSummaryLines(base, viewContext(120, "en")))[0]).toContain("7 requests (kilo ×7)");
  });
});
