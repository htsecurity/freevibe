/**
 * A TDD loop on one test (edit → npm test, the same test failing with a new assertion each time) is
 * progress: the turn must reach the model's answer, not end "stuck" on a loop the detector imagined.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hostSession, recordingHost, recordingRunner, scriptedTransport, textAnswer, toolAnswer } from "./helpers/agent-fixtures.js";
import { createTempProject, type TempProject } from "./helpers/temp-project.js";

let project: TempProject;
beforeEach(async () => {
  project = await createTempProject({ "src/parser.ts": "export const v = 'v0';\n" });
});
afterEach(async () => {
  await project.cleanup();
});

const ROUNDS = 5;

describe("TDD on one test, whole session", () => {
  it("edit → npm test failing with a different assertion each round ends done, with no loop notice", async () => {
    const assertions = ["expected undefined to be 2", "expected 1 to be 2", "expected 3 to be 2", "expected 2.5 to be 2", "expected NaN to be 2"];
    let runs = 0;
    const runner = {
      ...recordingRunner(),
      run: async () => {
        const assertion = assertions[runs] ?? "expected 0 to be 2";
        runs += 1;
        return { exitCode: 1, timedOut: false, interrupted: false, output: `> app@1.0.0 test\n> vitest run\n\n FAIL  tests/parser.test.ts > parser works\nAssertionError: ${assertion}\n`, droppedBytes: 0, ms: 10 };
      },
    };
    let answers = 0;
    const transport = scriptedTransport([], () => {
      answers += 1;
      if (answers === 1) return toolAnswer("or", [{ name: "read_file", args: { path: "src/parser.ts" } }]);
      const round = Math.floor((answers - 2) / 2);
      if (round >= ROUNDS) return textAnswer("or", "all green now");
      return answers % 2 === 0
        ? toolAnswer("or", [{ name: "edit_file", args: { path: "src/parser.ts", old_string: `v${round}'`, new_string: `v${round + 1}'` } }])
        : toolAnswer("or", [{ name: "run_command", args: { command: "npm test" } }]);
    });
    const host = recordingHost();
    const session = await hostSession(project.root, transport, host, { model: "or/free", mode: "auto-edit", runner, stepCap: 30 });
    const summary = await session.runTurn("make the parser test pass", new AbortController().signal);
    expect(summary.stoppedBy).toBe("done");
    expect(runs).toBe(ROUNDS);
    expect(host.notices().filter((n) => n.kind === "loop-detected")).toEqual([]);
  });
});
