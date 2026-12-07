/**
 * A4 item 3: the step cap ends a turn with a status report. The request before the cap is the loop's request
 * plus a wrap-up instruction, so the model says what is done, what is left and the next step. Since R4-1 it
 * keeps the loop's tools (the cached prefix) and never runs a call it makes (premium-cost-fork-prefix.test.ts). In
 * auto-edit, sandbox or with a /maxcost ceiling the turn may go on alone up to 3× the cap; a hard cap
 * (--max-requests, unattended runs) never grows. Scripted transport only.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { STEP_CAP_EXTENSION, WRAP_UP_NOTE } from "../src/agent/guards.js";
import type { ChatRequest } from "../src/agent/types.js";
import { hostSession, recordingHost, scriptedTransport, textAnswer, toolAnswer, type ScriptAnswer } from "./helpers/agent-fixtures.js";
import { createTempProject, type TempProject } from "./helpers/temp-project.js";

let project: TempProject;
beforeEach(async () => {
  project = await createTempProject({ "src/a.ts": "export const a = 1;\n" });
});
afterEach(async () => {
  await project.cleanup();
});

const signal = (): AbortSignal => new AbortController().signal;
const SUMMARY = "Done: read src. Left: the fix. Next: type continue.";

const isWrapUp = (request: ChatRequest): boolean => request.messages.some((message) => message.role === "user" && message.content === WRAP_UP_NOTE);

/** Reads a different line each step (no repeat); answers the wrap-up with SUMMARY. */
function busyTransport(onWrapUp: ScriptAnswer = textAnswer("alpha", SUMMARY)) {
  return scriptedTransport([], (request: ChatRequest, index: number) =>
    (isWrapUp(request) ? onWrapUp : toolAnswer("alpha", [{ name: "read_file", args: { path: "src/a.ts", offset: index + 1 } }])));
}

const lastContent = (request: ChatRequest | undefined): string => String(request?.messages.at(-1)?.content ?? "");

describe("step cap wrap-up", () => {
  it("sends the last request with the loop's tools and the wrap-up note, and stores the summary", async () => {
    const transport = busyTransport();
    const host = recordingHost();
    const session = await hostSession(project.root, transport, host, { stepCap: 3 });
    const summary = await session.runTurn("explore", signal());
    expect(summary).toMatchObject({ stoppedBy: "step-cap", requests: 3 });
    const requests = transport.requests();
    expect(requests).toHaveLength(3);
    expect(requests[1]?.tools).toBeDefined();
    expect(requests[2]?.tools).toEqual(requests[1]?.tools);
    expect(lastContent(requests[2])).toBe(WRAP_UP_NOTE);
    const last = session.history().at(-1);
    expect(last?.role === "assistant" ? last.text : "").toBe(SUMMARY);
    expect(host.notices()).toContainEqual({ kind: "landing" });
  });

  it("answers tool calls in the wrap-up as not run and still ends at the cap (after the firmer and the no-tools attempts)", async () => {
    const transport = busyTransport(toolAnswer("alpha", [{ name: "list_files", args: { path: "src" } }]));
    const session = await hostSession(project.root, transport, recordingHost(), { stepCap: 3 });
    expect(await session.runTurn("explore", signal())).toMatchObject({ stoppedBy: "step-cap", requests: 5 });
    expect(transport.requests().at(-1)?.tools).toBeUndefined();
    const last = session.history().at(-1);
    expect(last).toMatchObject({ role: "tool" });
    expect(last?.role === "tool" ? last.content : "").toContain("not run");
  });

  it("a turn that finishes before the cap never sees the note", async () => {
    const transport = scriptedTransport([toolAnswer("alpha", [{ name: "list_files", args: { path: "." } }]), textAnswer("alpha", "ok")]);
    const session = await hostSession(project.root, transport, recordingHost(), { stepCap: 3 });
    expect(await session.runTurn("explore", signal())).toMatchObject({ stoppedBy: "done", requests: 2 });
    expect(transport.requests().every((request) => request.tools !== undefined)).toBe(true);
  });
});

describe("continuing past the cap on its own", () => {
  it("auto-edit goes on up to 3× the cap, then wraps up", async () => {
    const transport = busyTransport();
    const session = await hostSession(project.root, transport, recordingHost(), { stepCap: 3, mode: "auto-edit" });
    expect(await session.runTurn("explore", signal())).toMatchObject({ stoppedBy: "step-cap", requests: 3 * STEP_CAP_EXTENSION });
    expect(transport.requests().filter(isWrapUp)).toHaveLength(1);
  });

  it("a /maxcost ceiling lets an ask-mode turn go on too", async () => {
    const transport = busyTransport();
    const session = await hostSession(project.root, transport, recordingHost(), { stepCap: 3, budgetUsd: 20, costOf: () => 0 });
    expect(await session.runTurn("explore", signal())).toMatchObject({ stoppedBy: "step-cap", requests: 3 * STEP_CAP_EXTENSION });
  });

  it("a $0 ceiling (free models only) is no reason to go on alone", async () => {
    const transport = busyTransport();
    const session = await hostSession(project.root, transport, recordingHost(), { stepCap: 3, budgetUsd: 0, costOf: () => 0 });
    expect(await session.runTurn("explore", signal())).toMatchObject({ stoppedBy: "step-cap", requests: 3 });
  });

  it("a hard cap (--max-requests) never grows", async () => {
    const transport = busyTransport();
    const session = await hostSession(project.root, transport, recordingHost(), { stepCap: 3, mode: "auto-edit", stepCapHard: true });
    expect(await session.runTurn("explore", signal())).toMatchObject({ stoppedBy: "step-cap", requests: 3 });
  });

  it("an unattended host's cap never grows", async () => {
    const transport = busyTransport();
    const host = recordingHost({ beforeRequest: () => ({ kind: "allow", landingNote: false }) });
    const session = await hostSession(project.root, transport, host, { stepCap: 3, mode: "auto-edit" });
    expect(await session.runTurn("explore", signal())).toMatchObject({ stoppedBy: "step-cap", requests: 3 });
  });
});
