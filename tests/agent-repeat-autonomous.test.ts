/**
 * A host nobody answers (headless -p, unattended) never stops on a repeat right away: the model gets the
 * note at the 3rd identical result and the run escalates at the 4th. Past that a bound applies: at the
 * REPEAT_STOP_AFTER-th identical result the turn ends with a status report (the loop's tools kept for the cache, R4-1) as "stuck",
 * instead of sending identical requests until the step cap (30, or 90 in auto-edit).
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { REPEAT_STOP_AFTER, REPEAT_WRAP_UP_NOTE } from "../src/agent/guards.js";
import type { ChatRequest, EscalationSignal, PermissionMode } from "../src/agent/types.js";
import { hostSession, recordingHost, scriptedTransport, textAnswer, toolAnswer, type MockTransport } from "./helpers/agent-fixtures.js";
import { createTempProject, type TempProject } from "./helpers/temp-project.js";

let project: TempProject;
beforeEach(async () => {
  project = await createTempProject({ "src/a.ts": "export const a = 1;\n" });
});
afterEach(async () => {
  await project.cleanup();
});

const signal = (): AbortSignal => new AbortController().signal;
const offersTools = (request: ChatRequest): boolean => (request.tools?.length ?? 0) > 0;

const isStuckWrapUp = (request: ChatRequest): boolean => request.messages.some((message) => message.role === "user" && message.content === REPEAT_WRAP_UP_NOTE);

/** The model reads the same file forever; the stuck wrap-up gets a status report. */
function sameReadForever(): MockTransport {
  return scriptedTransport([], (request) =>
    !isStuckWrapUp(request) ? toolAnswer("or", [{ name: "read_file", args: { path: "src/a.ts" } }]) : textAnswer("or", "Done: nothing. Left: the read keeps returning the same file."));
}

function headlessHost() {
  let escalations: readonly EscalationSignal[] = [];
  const host = { ...recordingHost({ answer: () => ({ kind: "stop" }) }), autonomous: true, escalate: (s: EscalationSignal) => { escalations = [...escalations, s]; } };
  return { host, escalations: () => escalations };
}

async function run(mode: PermissionMode, escalationModel?: string) {
  const transport = sameReadForever();
  const { host, escalations } = headlessHost();
  const session = await hostSession(project.root, transport, host, { model: "or/free", stepCap: 30, mode, ...(escalationModel ? { escalationModel: () => escalationModel } : {}) });
  const summary = await session.runTurn("go", signal());
  return { summary, transport, host, escalations: escalations() };
}

describe("autonomous host: the same call with the same result forever", () => {
  it("ask mode: ends stuck with a status report after REPEAT_STOP_AFTER identical results, not at the step cap", async () => {
    const { summary, transport, host, escalations } = await run("ask");
    expect(summary.stoppedBy).toBe("stuck");
    expect(transport.requests()).toHaveLength(REPEAT_STOP_AFTER + 1);
    const last = transport.requests().at(-1);
    expect(last !== undefined && offersTools(last)).toBe(true);
    expect(JSON.stringify(last?.messages.at(-1))).toContain(REPEAT_WRAP_UP_NOTE);
    expect(host.questions()).toEqual([]);
    expect(escalations[0]).toMatchObject({ reason: "repeat", tool: "read_file", times: 4 });
  });

  it("auto-edit (a sandbox or a saved ceiling): the same bound, not 3× the cap", async () => {
    const { summary, transport } = await run("auto-edit");
    expect(summary.stoppedBy).toBe("stuck");
    expect(transport.requests()).toHaveLength(REPEAT_STOP_AFTER + 1);
  });

  it("with an escalation model: escalates once at the 4th result, then stops at the bound", async () => {
    const { summary, transport, host } = await run("ask", "or/arch");
    expect(host.notices().filter((n) => n.kind === "escalated")).toHaveLength(1);
    expect(summary.stoppedBy).toBe("stuck");
    expect(transport.requests()).toHaveLength(REPEAT_STOP_AFTER + 1);
    expect(transport.requests().at(-1)?.model).toBe("or/arch");
  });
});
