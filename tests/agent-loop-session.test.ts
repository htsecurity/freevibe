/**
 * Session wiring of the agent loop (S11 with S3, S4, S9, S10): the session file and its turn record,
 * the undo journal, command grants, live command output, chat-only mode, the compact profile, the stall
 * bench on the tracked target, and the served model from the upstream feed.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSessionStore } from "../src/agent/session-store.js";
import { createUndoJournal } from "../src/agent/undo.js";
import { createDenyContext } from "../src/agent/fs/deny.js";
import { LANDING_NOTE } from "../src/agent/guards.js";
import { unansweredCalls } from "../src/agent/history.js";
import { systemClock } from "../src/agent/loop.js";
import type { UpstreamEvent } from "../src/agent/types.js";
import {
  errorAnswer,
  hostSession,
  recordingHost,
  recordingRunner,
  scriptedTransport,
  textAnswer,
  toolAnswer,
  type MockTransport,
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

describe("session file (S10)", () => {
  it("persists every entry, answers every call and records the turn", async () => {
    const store = createSessionStore({ redactor: { redact: (text) => text } });
    const writer = store.start(project.root);
    const transport = scriptedTransport([
      toolAnswer("alpha", [
        { name: "write_file", args: { path: "one.txt", content: "1" } },
        { name: "write_file", args: { path: "two.txt", content: "2" } },
      ]),
    ]);
    const session = await hostSession(project.root, transport, recordingHost({ permission: () => ({ kind: "deny" }) }), { writer });
    await session.runTurn("go", signal());
    await writer.flush();
    const loaded = await store.load(writer.id);
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    expect(loaded.session.entries).toEqual(session.history());
    expect(unansweredCalls(loaded.session.entries)).toEqual([]);
    expect(loaded.session.requests).toBe(1);
  });
});

describe("undo journal (S3)", () => {
  it("starts one entry per turn and records the files the turn wrote", async () => {
    const undo = createUndoJournal({ root: project.root, deny: await createDenyContext(project.root) });
    const transport = scriptedTransport([toolAnswer("alpha", [{ name: "write_file", args: { path: "new.txt", content: "x\n" } }]), textAnswer("alpha", "ok")]);
    const session = await hostSession(project.root, transport, recordingHost(), { undo, mode: "auto-edit" });
    await session.runTurn("go", signal());
    const plan = await undo.plan();
    expect(plan?.files.map((file) => [file.rel, file.action])).toEqual([["new.txt", "remove"]]);
  });
});

describe("commands (S4)", () => {
  it("«Sí, durante esta sesión» grants the exact command; the next identical one runs without asking", async () => {
    const runner = recordingRunner();
    const command = { name: "run_command", args: { command: "node build.js" } };
    const transport = scriptedTransport([toolAnswer("alpha", [command]), toolAnswer("alpha", [command]), textAnswer("alpha", "ok")]);
    const host = recordingHost({ permission: () => ({ kind: "allow-session" }) });
    const session = await hostSession(project.root, transport, host, { runner });
    await session.runTurn("go", signal());
    expect(host.permissions()).toHaveLength(1);
    expect(runner.calls()).toHaveLength(2);
    expect(session.grants.list()).toEqual(["node build.js"]);
    expect(session.mode()).toBe("ask");
  });

  it("streams live command lines as tool-output events of that call", async () => {
    const transport = scriptedTransport([toolAnswer("alpha", [{ name: "run_command", args: { command: "node x.js" } }]), textAnswer("alpha", "ok")]);
    const host = recordingHost();
    const runner = {
      calls: () => [],
      run: async (request: { onOutputLine?: (line: string) => void }) => {
        request.onOutputLine?.("building…");
        return { exitCode: 0, timedOut: false, interrupted: false, output: "building…\n", droppedBytes: 0, ms: 1 };
      },
    };
    const session = await hostSession(project.root, transport, host, { runner });
    await session.runTurn("go", signal());
    const callId = session.history().flatMap((entry) => (entry.role === "tool" ? [entry.callId] : []))[0];
    expect(host.events()).toContainEqual({ type: "tool-output", callId, line: "building…" });
  });
});

describe("request shape", () => {
  it("chat-only mode sends no tools", async () => {
    const transport = scriptedTransport([textAnswer("ollama", "hi")]);
    const session = await hostSession(project.root, transport, recordingHost(), { chatOnly: true });
    await session.runTurn("hello", signal());
    expect(transport.requests()[0]?.tools).toBeUndefined();
  });

  it("the compact profile (W ≤ 8,192) drops grep", async () => {
    const transport = scriptedTransport([textAnswer("ollama", "hi")]);
    const session = await hostSession(project.root, transport, recordingHost(), { window: () => 8_192 });
    await session.runTurn("hello", signal());
    expect(transport.requests()[0]?.tools?.map((tool) => tool.function.name)).toEqual(["read_file", "write_file", "edit_file", "list_files", "run_command", "project_map"]);
  });

  it("uses the session's model alias and stream: true", async () => {
    const transport = scriptedTransport([textAnswer("alpha", "hi")]);
    const session = await hostSession(project.root, transport, recordingHost(), { model: "freevibe/agent-fast" });
    await session.runTurn("hello", signal());
    expect(transport.requests()[0]).toMatchObject({ model: "freevibe/agent-fast", stream: true });
  });
});

describe("upstream feed (S7)", () => {
  function withServedModel(transport: MockTransport): MockTransport {
    return {
      ...transport,
      feed: {
        subscribe: (listener: (event: UpstreamEvent) => void) =>
          transport.feed.subscribe((event) => {
            listener(event);
            if (event.type === "attempt") listener({ type: "served-model", provider: event.provider, model: event.model, served: "kilo-auto/real-model" });
          }),
      },
    };
  }

  it("re-emits attempt events and records the served model in the answer's origin", async () => {
    const transport = withServedModel(scriptedTransport([textAnswer("kilo", "hi")]));
    const host = recordingHost();
    const session = await hostSession(project.root, transport, host);
    await session.runTurn("hello", signal());
    expect(host.events()).toContainEqual({ type: "attempt", n: 1, provider: "kilo", model: "kilo-model" });
    const assistant = session.history().find((entry) => entry.role === "assistant");
    expect(assistant?.role === "assistant" ? assistant.origin : undefined).toEqual({ provider: "kilo", model: "kilo-model", served: "kilo-auto/real-model" });
  });

  it("a stall benches the tracked target for 10 minutes as a timeout, then retries once", async () => {
    const benched: string[] = [];
    const transport = scriptedTransport([errorAnswer({ kind: "stall" }, { provider: "groq" }), textAnswer("alpha", "ok")]);
    const session = await hostSession(project.root, transport, recordingHost(), { bench: (target, ms, reason) => benched.push(`${target.provider}/${target.model} ${ms} ${reason}`) });
    const summary = await session.runTurn("go", signal());
    expect(benched).toEqual(["groq/groq-model 600000 timeout"]);
    expect(summary.stoppedBy).toBe("done");
  });
});

describe("failures inside the turn keep the history valid", () => {
  it("a permission prompt that throws becomes a failed result and the turn goes on", async () => {
    const transport = scriptedTransport([toolAnswer("alpha", [{ name: "write_file", args: { path: "one.txt", content: "1" } }]), textAnswer("alpha", "ok")]);
    const host = recordingHost({
      permission: () => {
        throw new Error("prompt closed");
      },
    });
    const session = await hostSession(project.root, transport, host);
    const summary = await session.runTurn("go", signal());
    expect(summary.stoppedBy).toBe("done");
    expect(unansweredCalls(session.history())).toEqual([]);
    expect(session.history().find((entry) => entry.role === "tool")).toMatchObject({ content: "The tool failed: prompt closed" });
  });

  it("a host question that throws still answers every call and emits turn-end before rethrowing", async () => {
    const same = toolAnswer("alpha", [{ name: "list_files", args: {} }, { name: "read_file", args: { path: "src/a.ts" } }]);
    const list = toolAnswer("alpha", [{ name: "list_files", args: {} }]);
    // The repeat guard asks on the 4th identical call with an identical result.
    const transport = scriptedTransport([list, list, list, same]);
    const host = recordingHost({
      answer: () => {
        throw new Error("screen gone");
      },
    });
    const session = await hostSession(project.root, transport, host);
    await expect(session.runTurn("go", signal())).rejects.toThrow("screen gone");
    expect(unansweredCalls(session.history())).toEqual([]);
    expect(host.events().filter((event) => event.type === "turn-end")).toEqual([{ type: "turn-end", summary: expect.objectContaining({ stoppedBy: "error" }) }]);
  });
});

describe("summary and landing note", () => {
  it("a landing note given on the summary send survives the compaction", async () => {
    let first = true;
    const transport = scriptedTransport([textAnswer("alpha", "Objective: x"), textAnswer("alpha", "ok")]);
    const host = recordingHost({
      beforeRequest: () => {
        const landingNote = first;
        first = false;
        return { kind: "allow", landingNote };
      },
    });
    const session = await hostSession(project.root, transport, host, { window: () => 16_384 });
    await session.runTurn("x".repeat(32_000), signal());
    expect(transport.requests()[0]?.tools).toEqual(transport.requests()[1]?.tools);
    const second = transport.requests()[1]?.messages ?? [];
    expect(second).toContainEqual({ role: "user", content: LANDING_NOTE });
    expect(second[1]).toMatchObject({ role: "user", content: expect.stringContaining("[Summary of the earlier conversation]") });
  });
});

describe("session options", () => {
  it("refuses a host with beforeRequest but no upstream feed (the budget could never count attempts)", async () => {
    const transport = scriptedTransport([]);
    const host = recordingHost({ beforeRequest: () => ({ kind: "allow", landingNote: false }) });
    await expect(hostSession(project.root, transport, host, { upstream: undefined })).rejects.toThrow(/upstream/);
  });
});

describe("systemClock (real timers)", () => {
  it("sleeps, and an abort ends a long sleep at once", async () => {
    expect(await systemClock.sleep(5, new AbortController().signal)).toBe(true);
    const controller = new AbortController();
    const started = Date.now();
    const pending = systemClock.sleep(60_000, controller.signal);
    setTimeout(() => controller.abort(), 5);
    expect(await pending).toBe(false);
    expect(Date.now() - started).toBeLessThan(2_000);
    const aborted = new AbortController();
    aborted.abort();
    expect(await systemClock.sleep(60_000, aborted.signal)).toBe(false);
  });
});
