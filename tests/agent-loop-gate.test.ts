/**
 * A13.11 S11 duties (sandbox §15.4, §15.10.2, A13.6): one send function that calls beforeRequest once
 * before every upstream send and honours allow / wait / stop; the step cap; one ToolContext per
 * session; AGENTS.md and the secret set from the real project; the quiescence gate for file tools.
 */
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LANDING_NOTE } from "../src/agent/guards.js";
import { SANDBOX_NOT_IDLE, createSessionToolContext } from "../src/agent/tools/index.js";
import type { LoopClock } from "../src/agent/loop.js";
import type { GateDecision, RequestGate } from "../src/agent/sandbox/types.js";
import { fakeSandboxExecutor } from "./helpers/fake-sandbox-executor.js";
import {
  emptyAnswer,
  errorAnswer,
  hostSession,
  lastSummary,
  recordingHost,
  sandboxSession,
  scriptedTransport,
  textAnswer,
  toolAnswer,
  toolResults,
  type ScriptAnswer,
} from "./helpers/agent-fixtures.js";
import { createTempProject, type TempProject } from "./helpers/temp-project.js";

const ALLOW: GateDecision = { kind: "allow", landingNote: false };

let project: TempProject;

beforeEach(async () => {
  project = await createTempProject({ "src/a.ts": "export const a = 1;\n" });
});

afterEach(async () => {
  await project.cleanup();
});

/** A host whose beforeRequest allows and records every gate. */
const allowingHost = (decide: (gate: RequestGate) => GateDecision = () => ALLOW) => recordingHost({ beforeRequest: decide });

describe("beforeRequest: allow, wait, stop", () => {
  it("stop before the first send ends the turn with stoppedBy = reason and sends nothing", async () => {
    const transport = scriptedTransport([textAnswer("alpha", "hi")]);
    const host = allowingHost(() => ({ kind: "stop", reason: "requests" }));
    const session = await hostSession(project.root, transport, host);
    const summary = await session.runTurn("hello", new AbortController().signal);
    expect(summary.stoppedBy).toBe("requests");
    expect(transport.sends()).toBe(0);
    expect(lastSummary(host)?.stoppedBy).toBe("requests");
  });

  it("stop after a send makes 0 extra sends and keeps every call answered", async () => {
    const transport = scriptedTransport([toolAnswer("alpha", [{ name: "read_file", args: { path: "src/a.ts" } }]), textAnswer("alpha", "done")]);
    const host = allowingHost((gate) => (gate.appRequests >= 1 ? { kind: "stop", reason: "deadline" } : ALLOW));
    const session = await hostSession(project.root, transport, host);
    const summary = await session.runTurn("read it", new AbortController().signal);
    expect(summary.stoppedBy).toBe("deadline");
    expect(transport.sends()).toBe(1);
    expect(toolResults(session)).toHaveLength(1);
  });

  it("wait emits a waiting notice, sleeps until then, asks again and sends", async () => {
    let first = true;
    const transport = scriptedTransport([textAnswer("alpha", "hi")]);
    const host = recordingHost({
      beforeRequest: (gate) => {
        if (!first) return ALLOW;
        first = false;
        return { kind: "wait", until: gate.now + 5_000, reason: "pace" };
      },
    });
    const session = await hostSession(project.root, transport, host);
    const summary = await session.runTurn("hello", new AbortController().signal);
    expect(summary.stoppedBy).toBe("done");
    expect(host.notices()).toContainEqual(expect.objectContaining({ kind: "waiting", reason: "pace" }));
    expect(host.gates()).toHaveLength(2);
    expect(host.gates()[1]?.now).toBeGreaterThanOrEqual((host.gates()[0]?.now ?? 0) + 5_000);
    expect(transport.sends()).toBe(1);
  });

  it("a wait is abortable: Esc ends the turn as the user's stop with 0 sends", async () => {
    const controller = new AbortController();
    const hanging: LoopClock = {
      now: () => 1_000,
      sleep: (_ms, signal) =>
        new Promise((resolve) => {
          if (signal.aborted) resolve(false);
          else signal.addEventListener("abort", () => resolve(false), { once: true });
        }),
    };
    const transport = scriptedTransport([textAnswer("alpha", "hi")]);
    const host = recordingHost({ beforeRequest: (gate) => ({ kind: "wait", until: gate.now + 3_600_000, reason: "shared-hour" }) });
    const emit = host.emit;
    const session = await hostSession(project.root, transport, { ...host, emit: (event) => {
      emit(event);
      if (event.type === "notice" && event.notice.kind === "waiting") controller.abort();
    } }, { clock: hanging });
    const summary = await session.runTurn("hello", controller.signal);
    expect(summary.stoppedBy).toBe("user");
    expect(transport.sends()).toBe(0);
  });

  it("allow with landingNote appends the §15.10 note once and emits `landing`", async () => {
    const transport = scriptedTransport([textAnswer("alpha", "summary")]);
    const host = allowingHost(() => ({ kind: "allow", landingNote: true }));
    const session = await hostSession(project.root, transport, host);
    await session.runTurn("hello", new AbortController().signal);
    const messages = transport.requests()[0]?.messages ?? [];
    expect(messages[messages.length - 1]).toEqual({ role: "user", content: LANDING_NOTE });
    expect(host.notices().filter((notice) => notice.kind === "landing")).toHaveLength(1);
  });

  it("passes counters: step, appRequests and upstream attempts from attempt events", async () => {
    const transport = scriptedTransport([{ ...toolAnswer("alpha", [{ name: "list_files", args: {} }]), attempts: 3 }, textAnswer("alpha", "ok")]);
    const host = allowingHost();
    const session = await hostSession(project.root, transport, host);
    await session.runTurn("look", new AbortController().signal);
    expect(host.gates().map((gate) => [gate.step, gate.appRequests, gate.attemptsUsed])).toEqual([
      [1, 0, 0],
      [2, 1, 3],
    ]);
  });
});

describe("one send function: every path asks beforeRequest exactly once per send", () => {
  const paths: readonly (readonly [string, readonly ScriptAnswer[]])[] = [
    ["empty answer retry", [emptyAnswer("alpha"), textAnswer("beta", "ok")]],
    ["stream broken retry", [errorAnswer({ kind: "stream_broken", partialText: "par" }), textAnswer("beta", "ok")]],
    ["stall retry", [errorAnswer({ kind: "stall" }), textAnswer("beta", "ok")]],
    ["context overflow retry", [errorAnswer({ kind: "http", status: 400, message: "maximum context length exceeded" }), textAnswer("beta", "ok")]],
    ["countdown resend", [errorAnswer({ kind: "rate_limited", retryAfterMs: 1_000, attempts: [] }), textAnswer("beta", "ok")]],
    ["markup-leak retry", [textAnswer("alpha", '<tool_call>{"name":"read_file"}</tool_call>'), textAnswer("beta", "ok")]],
  ];
  for (const [name, script] of paths) {
    it(name, async () => {
      const transport = scriptedTransport(script);
      const host = recordingHost({ beforeRequest: () => ALLOW, answer: () => ({ kind: "retry-other-model" }) });
      const session = await hostSession(project.root, transport, host, { bench: () => undefined });
      const summary = await session.runTurn("go", new AbortController().signal);
      expect(summary.stoppedBy).toBe("done");
      expect(transport.sends()).toBe(2);
      expect(host.gates()).toHaveLength(2);
    });
  }

  it("the automatic summary", async () => {
    const transport = scriptedTransport([textAnswer("alpha", "Objective: x"), textAnswer("alpha", "ok")]);
    const host = allowingHost();
    const session = await hostSession(project.root, transport, host, { window: () => 16_384 });
    await session.runTurn("x".repeat(32_000), new AbortController().signal);
    // R4-1: the summary keeps the loop's tools, for the cached prefix.
    expect(transport.requests()[0]?.tools).toEqual(transport.requests()[1]?.tools);
    expect(transport.sends()).toBe(2);
    expect(host.gates()).toHaveLength(2);
  });

  it("/compactar", async () => {
    const transport = scriptedTransport([textAnswer("alpha", "Objective: x")]);
    const host = allowingHost();
    const session = await hostSession(project.root, transport, host);
    expect(await session.compact(new AbortController().signal)).toBe(true);
    expect(host.gates()).toHaveLength(1);
    expect(session.history()).toHaveLength(1);
  });

  it("a user choosing to wait again on 429 is still bounded by maxAttempts + 4 attempts", async () => {
    const maxAttempts = 6;
    const forever = errorAnswer({ kind: "rate_limited", retryAfterMs: 1_000, attempts: [] }, { attempts: 5, provider: "kilo" });
    const transport = scriptedTransport([], forever);
    const host = recordingHost({
      beforeRequest: (gate) => (gate.attemptsUsed >= maxAttempts ? { kind: "stop", reason: "requests" } : ALLOW),
      answer: () => ({kind:"continue"}),
    });
    const session = await hostSession(project.root, transport, host, { stepCap: maxAttempts });
    const summary = await session.runTurn("go", new AbortController().signal);
    expect(summary.stoppedBy).toBe("requests");
    expect(transport.attempts()).toBeLessThanOrEqual(maxAttempts + 4);
    expect(transport.attempts()).toBe(maxAttempts + 4);
    expect(host.questions()).toEqual([expect.objectContaining({kind:"quota"})]);
  });

  it("without beforeRequest, the step cap still bounds explicitly accepted retries after a short 429", async () => {
    const forever = errorAnswer({ kind: "rate_limited", retryAfterMs: 1_000, attempts: [] });
    const transport = scriptedTransport([], forever);
    const host = recordingHost({answer: () => ({kind:"continue"})});
    const session = await hostSession(project.root, transport, host, { stepCap: 4 });
    const summary = await session.runTurn("go", new AbortController().signal);
    expect(summary.stoppedBy).toBe("step-cap");
    expect(transport.sends()).toBe(4);
    expect(host.questions().map(q => q.kind)).toEqual(["quota","quota","quota"]);
  });
});

describe("step cap", () => {
  it("stops locally after stepCap requests, plus only the wrap-up's two retries when it keeps calling tools (R4-1)", async () => {
    const loop = toolAnswer("alpha", [{ name: "list_files", args: {} }]);
    const transport = scriptedTransport([], () => ({ ...loop, events: loop.events }));
    const host = recordingHost();
    const session = await hostSession(project.root, transport, host, { stepCap: 2 });
    const summary = await session.runTurn("go", new AbortController().signal);
    expect(summary.stoppedBy).toBe("step-cap");
    expect(summary.requests).toBe(4);
    expect(transport.sends()).toBe(4);
    expect(transport.requests().at(-1)?.tools).toBeUndefined();
  });
});

describe("one ToolContext per session", () => {
  it("is built once from the session executor and never swapped", async () => {
    const transport = scriptedTransport([textAnswer("alpha", "a"), textAnswer("alpha", "b")]);
    const session = await hostSession(project.root, transport, recordingHost());
    const context = session.context;
    expect(context.executor).toBe(session.executor);
    expect(context.root).toBe(session.executor.root);
    const first = new AbortController();
    await session.runTurn("one", first.signal);
    expect(context.signal).toBe(first.signal);
    session.setMode("plan");
    expect(context.mode).toBe("plan");
    const second = new AbortController();
    await session.runTurn("two", second.signal);
    expect(session.context).toBe(context);
    expect(context.signal).toBe(second.signal);
  });

  it("the factory sets root from executor.root and throws on a mismatch", () => {
    const fake = fakeSandboxExecutor();
    const live = {
      redactor: { redact: (t: string) => t, redactCommandOutput: (t: string) => t, longestSecret: 0 },
      signal: () => new AbortController().signal,
      mode: () => "ask" as const,
      outBudgetChars: () => 2_000,
      onOutputLine: () => undefined,
    };
    expect(createSessionToolContext(fake.executor, live).root).toBe(fake.executor.root);
    expect(() => createSessionToolContext(fake.executor, live, fake.executor.projectRoot)).toThrow(/root/);
  });
});

describe("sandbox session", () => {
  it("loads AGENTS.md and the secret set from the real project, never the copy", async () => {
    await project.write("AGENTS.md", "REAL-PROJECT-RULES\n");
    await project.write(".env", "API_TOKEN=abcd1234efgh5678\n");
    await project.writeOutside("AGENTS.md", "COPY-RULES\n");
    const fake = fakeSandboxExecutor({
      root: project.outside,
      projectRoot: project.root,
      outcome: () => ({ kind: "ran", result: { exitCode: 0, timedOut: false, interrupted: false, output: "token abcd1234efgh5678\n", droppedBytes: 0, ms: 1 } }),
    });
    const transport = scriptedTransport([toolAnswer("alpha", [{ name: "run_command", args: { command: "cat x" } }]), textAnswer("alpha", "ok")]);
    const session = await sandboxSession(fake.executor, transport, recordingHost());
    await session.runTurn("go", new AbortController().signal);
    const system = transport.requests()[0]?.messages[0];
    expect(system?.role).toBe("system");
    expect(system?.content).toContain("REAL-PROJECT-RULES");
    expect(system?.content).not.toContain("COPY-RULES");
    expect(system?.content).toContain(fake.executor.promptNote);
    expect(toolResults(session)[0]).toContain("[redacted]");
    expect(toolResults(session)[0]).not.toContain("abcd1234efgh5678");
  });

  it("refuses every file tool while the executor is not quiescent and touches no file", async () => {
    await project.writeOutside("keep.txt", "original\n");
    const fake = fakeSandboxExecutor({ root: project.outside, projectRoot: project.root, quiescent: false });
    const before = await stat(join(project.outside, "keep.txt"));
    const calls = [
      { name: "read_file", args: { path: "keep.txt" } },
      { name: "list_files", args: {} },
      { name: "grep", args: { pattern: "original" } },
      { name: "write_file", args: { path: "new.txt", content: "x" } },
      { name: "edit_file", args: { path: "keep.txt", old_string: "original", new_string: "changed" } },
    ];
    const transport = scriptedTransport([toolAnswer("alpha", calls), textAnswer("alpha", "ok")]);
    const host = recordingHost();
    const session = await sandboxSession(fake.executor, transport, host);
    await session.runTurn("go", new AbortController().signal);
    expect(toolResults(session)).toEqual(calls.map(() => SANDBOX_NOT_IDLE));
    expect(host.permissions()).toHaveLength(0);
    await expect(stat(join(project.outside, "new.txt"))).rejects.toThrow();
    expect(await readFile(join(project.outside, "keep.txt"), "utf8")).toBe("original\n");
    const after = await stat(join(project.outside, "keep.txt"));
    expect(after.mtimeMs).toBe(before.mtimeMs);
  });

  it("runs file tools in the copy while quiescent (edits without a prompt)", async () => {
    const fake = fakeSandboxExecutor({ root: project.outside, projectRoot: project.root });
    const transport = scriptedTransport([toolAnswer("alpha", [{ name: "write_file", args: { path: "new.txt", content: "hello\n" } }]), textAnswer("alpha", "ok")]);
    const host = recordingHost();
    const session = await sandboxSession(fake.executor, transport, host);
    const summary = await session.runTurn("go", new AbortController().signal);
    expect(await readFile(join(project.outside, "new.txt"), "utf8")).toBe("hello\n");
    expect(host.permissions()).toHaveLength(0);
    expect(summary.filesChanged).toEqual([{ path: "new.txt", added: 1, removed: 0 }]);
    await expect(stat(project.path("new.txt"))).rejects.toThrow();
  });

  it("a lost lease ends the turn with the sandbox-lost notice", async () => {
    const fake = fakeSandboxExecutor({ root: project.outside, projectRoot: project.root });
    fake.loseLease("vm-stopped");
    const transport = scriptedTransport([toolAnswer("alpha", [{ name: "run_command", args: { command: "ls" } }]), textAnswer("alpha", "ok")]);
    const host = recordingHost();
    const session = await sandboxSession(fake.executor, transport, host);
    const summary = await session.runTurn("go", new AbortController().signal);
    expect(summary.stoppedBy).toBe("sandbox-lost");
    expect(host.notices()).toContainEqual({ kind: "sandbox-lost", reason: "vm-stopped" });
    expect(transport.sends()).toBe(1);
    expect(fake.runs()).toHaveLength(0);
  });
});
