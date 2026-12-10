/**
 * v0.4 orch a5#3 (second half): the advisor the loop asks by itself when a turn goes in circles was
 * billed but had no /stats row and was missing from the turn's request count. Its consult now reports
 * what the meter billed and the turn summary counts it. Scripted transport only.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SessionStatsTracker } from "../src/agent/stats.js";
import type { ChatRequest } from "../src/agent/types.js";
import { hostSession, recordingHost, recordingRunner, scriptedTransport, textAnswer, toolAnswer } from "./helpers/agent-fixtures.js";
import { createTempProject, type TempProject } from "./helpers/temp-project.js";

let project: TempProject;
beforeEach(async () => { project = await createTempProject({ "src/a.ts": "export const a = 1;\n" }); });
afterEach(async () => { await project.cleanup(); });

function failingBuilds() {
  let runs = 0;
  return {
    ...recordingRunner(),
    run: async () => {
      runs += 1;
      return { exitCode: 1, timedOut: false, interrupted: false, output: `/project/src/scene-${runs}.tsx:5:0: ERROR: Decorators are not valid here\n`, droppedBytes: 0, ms: 100 };
    },
  };
}

/** Three failing builds trigger the loop detector; the request without tools is the advisor's. */
function loopTransport() {
  let builds = 0;
  const commands = ["npm run build", "npx vite build", "npm exec vite build"];
  return scriptedTransport([], (request: ChatRequest) => {
    if (request.tools === undefined) return textAnswer("adv", "Use the legacy decorators flag.");
    const command = commands[builds];
    builds += 1;
    return command === undefined ? textAnswer("or", "Fixed the decorator.") : toolAnswer("or", [{ name: "run_command", args: { command } }]);
  });
}

describe("the loop's own advisor consult", () => {
  it("gets an advisor row in /stats and is counted in the turn summary", async () => {
    const stats = new SessionStatsTracker(0, undefined, () => 0);
    const host = recordingHost();
    const session = await hostSession(project.root, loopTransport(), host, {
      model: "or/main-model", runner: failingBuilds(), advisorModels: () => ["adv/one"], costOf: () => 0,
      onAdvisorRequest: (event) => stats.recordRequestDone(event, "advisor"),
    });
    const summary = await session.runTurn("Make the scene compile", new AbortController().signal);
    session.close();
    expect(host.events()).toContainEqual(expect.objectContaining({ type: "advisor" }));
    expect(stats.snapshot({ effort: "medium" }).byModel).toMatchObject([{ role: "advisor", requests: 1, provider: "adv" }]);
    expect(summary.helperRequests).toEqual({ subtasks: 0, advisor: 1 });
  });
});
