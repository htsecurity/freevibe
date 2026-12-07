/**
 * The §6.4 repeat guard: a repeat is the same call with the same result while nothing changed. The
 * first hit is a note for the model; an interactive host is asked only on the 2nd hit; a host nobody
 * answers (headless, unattended) never stops on a repeat, it gets the note and an escalation signal.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { RunProcessRequest } from "../src/agent/exec/run.js";
import type { ExecResult } from "../src/agent/sandbox/types.js";
import type { EscalationSignal } from "../src/agent/types.js";
import { hostSession, recordingHost, scriptedTransport, textAnswer, toolAnswer, toolResults, type RecordingRunner } from "./helpers/agent-fixtures.js";
import { createTempProject, type TempProject } from "./helpers/temp-project.js";

let project: TempProject;

beforeEach(async () => {
  project = await createTempProject({ "src/a.ts": "export const a = 1;\n" });
});

afterEach(async () => {
  await project.cleanup();
});

const signal = (): AbortSignal => new AbortController().signal;
const FAILING = "> app@1.0.0 test\n> vitest run\n\n FAIL  tests/a.test.ts > adds\nAssertionError: expected 1 to be 2\n";

/** Answers each command with the next scripted output (exit code, text); the time changes every run. */
function scriptedRunner(outputs: readonly (readonly [number, string])[]): RecordingRunner {
  let calls: readonly RunProcessRequest[] = [];
  return {
    run: async (request): Promise<ExecResult> => {
      const [exitCode, output] = outputs[Math.min(calls.length, outputs.length - 1)] ?? [0, ""];
      calls = [...calls, request];
      return { exitCode, timedOut: false, interrupted: false, output, droppedBytes: 0, ms: 100 + calls.length * 37 };
    },
    calls: () => calls,
  };
}

const command = (text: string) => toolAnswer("alpha", [{ name: "run_command", args: { command: text, why: "verify" } }]);
const edit = (from: string, to: string) => toolAnswer("alpha", [{ name: "edit_file", args: { path: "src/a.ts", old_string: from, new_string: to } }]);
const sameResultNotes = (results: readonly string[]): readonly boolean[] => results.map((content) => content.includes("Same call, same result"));

describe("repeat guard: only an identical call with an identical result counts", () => {
  it("edit → test ×3 under a host whose questions answer stop ends with done", async () => {
    const runner = scriptedRunner([[1, FAILING], [1, FAILING], [0, "PASS\n"]]);
    const transport = scriptedTransport([
      edit("= 1", "= 2"), command("npm test"),
      edit("= 2", "= 3"), command("npm test"),
      edit("= 3", "= 4"), command("npm test"),
      textAnswer("alpha", "Fixed."),
    ]);
    const host = recordingHost({ answer: () => ({ kind: "stop" }) });
    const session = await hostSession(project.root, transport, host, { runner, mode: "auto-edit" });
    const summary = await session.runTurn("fix the failing test", signal());
    expect(host.questions()).toEqual([]);
    expect(summary).toMatchObject({ stoppedBy: "done", commandsRun: 3 });
    expect(sameResultNotes(toolResults(session)).some(Boolean)).toBe(false);
  });

  it("the same failing call with an unchanged result 3× gets a note, not a stop", async () => {
    const runner = scriptedRunner([[1, FAILING]]);
    const transport = scriptedTransport([command("npm test"), command("npm test"), command("npm test"), textAnswer("alpha", "It still fails.")]);
    const host = recordingHost({ answer: () => ({ kind: "stop" }) });
    const session = await hostSession(project.root, transport, host, { runner });
    const summary = await session.runTurn("make the tests pass", signal());
    expect(host.questions()).toEqual([]);
    expect(summary.stoppedBy).toBe("done");
    const results = toolResults(session);
    expect(sameResultNotes(results)).toEqual([false, false, true]);
    expect(results[2]).toContain("FAIL tests/a.test.ts > adds");
    expect(results[2]).toContain("change approach");
  });

  it("asks an interactive host only on the 2nd hit; «Parar» stops before the call runs", async () => {
    const runner = scriptedRunner([[1, FAILING]]);
    const transport = scriptedTransport([command("npm test"), command("npm test"), command("npm test"), command("npm test"), textAnswer("alpha", "never")]);
    const host = recordingHost({ answer: () => ({ kind: "stop" }) });
    const session = await hostSession(project.root, transport, host, { runner });
    const summary = await session.runTurn("make the tests pass", signal());
    expect(host.questions()).toEqual([{ kind: "repeating", tool: "run_command", times: 4 }]);
    expect(summary.stoppedBy).toBe("user");
    expect(runner.calls()).toHaveLength(3);
    expect(toolResults(session)).toHaveLength(4);
  });

  it("a host nobody answers never stops on a repeat: it gets the note and an escalation signal", async () => {
    const runner = scriptedRunner([[1, FAILING]]);
    const transport = scriptedTransport([...Array.from({ length: 5 }, () => command("npm test")), textAnswer("alpha", "Blocked: the test keeps failing.")]);
    let escalations: readonly EscalationSignal[] = [];
    const host = { ...recordingHost(), autonomous: true, escalate: (signal: EscalationSignal) => { escalations = [...escalations, signal]; } };
    const session = await hostSession(project.root, transport, host, { runner });
    const summary = await session.runTurn("make the tests pass", signal());
    expect(host.questions()).toEqual([]);
    expect(summary.stoppedBy).toBe("done");
    expect(runner.calls()).toHaveLength(5);
    expect(sameResultNotes(toolResults(session))).toEqual([false, false, true, true, true]);
    expect(escalations[0]).toMatchObject({ reason: "repeat", tool: "run_command", times: 4 });
    expect(escalations[0]?.detail).toContain("FAIL tests/a.test.ts > adds");
  });

  it("a successful install between the runs resets the count", async () => {
    const runner = scriptedRunner([[1, FAILING], [1, FAILING], [0, "added 3 packages\n"], [1, FAILING]]);
    const transport = scriptedTransport([command("npm test"), command("npm test"), command("npm install vitest"), command("npm test"), textAnswer("alpha", "ok")]);
    const session = await hostSession(project.root, transport, recordingHost(), { runner });
    await session.runTurn("make the tests pass", signal());
    expect(sameResultNotes(toolResults(session)).some(Boolean)).toBe(false);
  });

  it("the same call with a different result each time is not a repeat", async () => {
    const runner = scriptedRunner([[1, "FAIL tests/a.test.ts\n"], [1, "FAIL tests/b.test.ts\n"], [1, "FAIL tests/c.test.ts\n"]]);
    const transport = scriptedTransport([command("npm test"), command("npm test"), command("npm test"), textAnswer("alpha", "ok")]);
    const host = recordingHost();
    const session = await hostSession(project.root, transport, host, { runner });
    await session.runTurn("make the tests pass", signal());
    expect(host.questions()).toEqual([]);
    expect(sameResultNotes(toolResults(session)).some(Boolean)).toBe(false);
  });
});
