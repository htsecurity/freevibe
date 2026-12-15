/**
 * §12.2 scenarios 1–8 against a mock transport (S11 "Done when"), plus the §6.4 / §6.6 / A15.6 paths
 * the scenarios touch: cancel, deny, and a `[DONE]` with no finish_reason.
 */
import { readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OMIT_MIN_CHARS, OMITTED_TOOL_RESULT } from "../src/agent/context.js";
import { INTERRUPTED_RESULT, LENGTH_CUT_RESULT, REPEATED_FAILURE_NOTE, UNKNOWN_FINISH_RESULT } from "../src/agent/guards.js";
import { CALL_ID_PATTERN } from "../src/agent/history.js";
import type { AgentEvent, AnswerOrigin, ChatRequest, WireMessage } from "../src/agent/types.js";
import {
  errorAnswer,
  hostSession,
  recordingHost,
  recordingRunner,
  scriptedTransport,
  servedEvent,
  textAnswer,
  toolAnswer,
  toolResults,
} from "./helpers/agent-fixtures.js";
import { createTempProject, type TempProject } from "./helpers/temp-project.js";

let project: TempProject;

beforeEach(async () => {
  project = await createTempProject({ "src/a.ts": "export const a = 1;\n", "src/b.ts": "export const b = 2;\n" });
});

afterEach(async () => {
  await project.cleanup();
});

const signal = (): AbortSignal => new AbortController().signal;
const exists = async (rel: string): Promise<boolean> => stat(project.path(rel)).then(() => true, () => false);
const answers = (events: readonly AgentEvent[]): readonly AnswerOrigin[] => events.flatMap((event) => (event.type === "answer" ? [event.origin] : []));

describe("§12.2 scenario 1: a scripted 3-step tool sequence that creates files", () => {
  it("writes the files, runs the command and ends with the summary", async () => {
    const runner = recordingRunner("all good\n");
    const transport = scriptedTransport([
      toolAnswer("alpha", [{ name: "write_file", args: { path: "hello.txt", content: "hello\n" } }]),
      toolAnswer("alpha", [{ name: "write_file", args: { path: "lib/util.js", content: "export const x = 1;\nexport const y = 2;\n" } }]),
      toolAnswer("alpha", [{ name: "run_command", args: { command: "node lib/util.js", why: "check it" } }]),
      textAnswer("alpha", "Created hello.txt and lib/util.js."),
    ]);
    const host = recordingHost();
    const session = await hostSession(project.root, transport, host, { runner });
    const summary = await session.runTurn("create the files", signal());
    expect(await readFile(project.path("hello.txt"), "utf8")).toBe("hello\n");
    expect(await readFile(project.path("lib/util.js"), "utf8")).toContain("export const y");
    expect(runner.calls().map((call) => call.command)).toEqual(["node lib/util.js"]);
    expect(summary).toMatchObject({ stoppedBy: "done", requests: 4, commandsRun: 1, byProvider: { alpha: 4 } });
    expect(summary.filesChanged).toEqual([
      { path: "hello.txt", added: 1, removed: 0 },
      { path: "lib/util.js", added: 2, removed: 0 },
    ]);
    expect(host.permissions().map((request) => request.kind)).toEqual(["file", "file", "command"]);
  });
});

describe("§12.2 scenario 2: alpha and beta alternate per step", () => {
  it("keeps ids valid across providers and changes the answer tag", async () => {
    const transport = scriptedTransport([
      toolAnswer("alpha", [{ name: "read_file", args: { path: "src/a.ts" }, id: "call_A_1" }]),
      toolAnswer("beta", [{ name: "read_file", args: { path: "src/b.ts" }, id: "toolu_01XYZ_very_long_provider_id" }]),
      textAnswer("alpha", "Both files read."),
    ]);
    const host = recordingHost();
    const session = await hostSession(project.root, transport, host, { privacyOf: (provider) => (provider === "alpha" ? "no" : "yes") });
    await session.runTurn("read both", signal());
    expect(answers(host.events()).map((origin) => origin.provider)).toEqual(["alpha", "beta", "alpha"]);
    expect(host.notices().filter((notice) => notice.kind === "provider-switch")).toEqual([
      expect.objectContaining({ from: expect.objectContaining({ provider: "alpha" }), to: expect.objectContaining({ provider: "beta" }), privacyWorse: true }),
      expect.objectContaining({ from: expect.objectContaining({ provider: "beta" }), to: expect.objectContaining({ provider: "alpha" }), privacyWorse: false }),
    ]);
    const third = transport.requests()[2]?.messages ?? [];
    const assistants = third.filter((message): message is Extract<WireMessage, { role: "assistant" }> => message.role === "assistant");
    expect(assistants.map((message) => message.freevibe_origin)).toEqual(["alpha", "beta"]);
    const ids = assistants.flatMap((message) => message.tool_calls ?? []).map((call) => call.id);
    expect(ids.every((id) => CALL_ID_PATTERN.test(id))).toBe(true);
    const toolIds = third.flatMap((message) => (message.role === "tool" ? [message.tool_call_id] : []));
    expect(toolIds).toEqual(ids);
  });
});

describe("§12.2 scenario 3: 429 on every target mid-task", () => {
  const first = toolAnswer("alpha", [{ name: "read_file", args: { path: "src/a.ts" } }]);

  it("waits up to 120 s with a countdown, resends, and keeps the history", async () => {
    const transport = scriptedTransport([first, errorAnswer({ kind: "rate_limited", retryAfterMs: 30_000, attempts: [] }), textAnswer("beta", "done")]);
    const host = recordingHost();
    const session = await hostSession(project.root, transport, host);
    const summary = await session.runTurn("go", signal());
    expect(summary.stoppedBy).toBe("done");
    const countdown = host.events().flatMap((event) => (event.type === "countdown" ? [event.secondsLeft] : []));
    expect(countdown[0]).toBe(30);
    expect(countdown[countdown.length - 1]).toBe(1);
    expect(transport.requests()[2]?.messages).toEqual(transport.requests()[1]?.messages);
    expect(toolResults(session)).toHaveLength(1);
  });

  it("opens the quota choice on a second short 429 instead of polling indefinitely", async () => {
    const limited=()=>errorAnswer({kind:"rate_limited",retryAfterMs:5000,attempts:[{provider:"alpha",model:"m",kind:"rate_limited",status:429}]});
    const transport=scriptedTransport([limited(),limited(),textAnswer("beta","unexpected")]);
    const host=recordingHost({answer:()=>({kind:"stop"})});
    const session=await hostSession(project.root,transport,host);
    const summary=await session.runTurn("go",signal());
    expect(transport.sends()).toBe(2);
    expect(host.questions()).toEqual([expect.objectContaining({kind:"quota"})]);
    expect(summary.stoppedBy).toBe("quota");
  });

  it("over 120 s opens the quota card; «wait until» resends after the wait", async () => {
    const transport = scriptedTransport([
      first,
      errorAnswer({ kind: "rate_limited", retryAfterMs: 600_000, attempts: [{ provider: "alpha", model: "m", kind: "rate_limited", status: 429 }] }),
      textAnswer("beta", "done"),
    ]);
    const host = recordingHost({ answer: (question) => (question.kind === "quota" && question.resetsAt !== undefined ? { kind: "wait-until", at: question.resetsAt } : { kind: "stop" }) });
    const session = await hostSession(project.root, transport, host, { localAvailable: () => true });
    const summary = await session.runTurn("go", signal());
    expect(host.questions()).toEqual([expect.objectContaining({ kind: "quota", localAvailable: true, attempts: [expect.objectContaining({ provider: "alpha" })] })]);
    expect(host.notices()).toContainEqual(expect.objectContaining({ kind: "waiting", reason: "quota" }));
    expect(summary.stoppedBy).toBe("done");
    expect(transport.sends()).toBe(3);
  });

  it("«Parar aquí» ends with stoppedBy quota and the history intact", async () => {
    const transport = scriptedTransport([first, errorAnswer({ kind: "rate_limited", attempts: [] })]);
    const host = recordingHost({ answer: () => ({ kind: "stop" }) });
    const session = await hostSession(project.root, transport, host);
    const summary = await session.runTurn("go", signal());
    expect(summary.stoppedBy).toBe("quota");
    expect(session.history().map((entry) => entry.role)).toEqual(["user", "assistant", "tool"]);
  });

  it("«Seguir con tu modelo local» switches the model alias", async () => {
    const transport = scriptedTransport([first, errorAnswer({ kind: "rate_limited", attempts: [] }), textAnswer("ollama", "done")]);
    const host = recordingHost({ answer: () => ({ kind: "use-local" }) });
    const session = await hostSession(project.root, transport, host, { localAvailable: () => true });
    await session.runTurn("go", signal());
    expect(transport.requests().map((request) => request.model)).toEqual(["freevibe/agent", "freevibe/agent", "freevibe/agent-local"]);
  });
});

describe("§12.2 scenario 4: a stream cut after the first byte", () => {
  it("benches the target, drops the partial answer and lands on the other target", async () => {
    const benched: string[] = [];
    const transport = scriptedTransport([
      { events: [servedEvent("alpha"), { type: "text", text: "Let me" }, { type: "error", error: { kind: "stream_broken", partialText: "Let me" } }] },
      textAnswer("beta", "Done."),
    ]);
    const host = recordingHost();
    const session = await hostSession(project.root, transport, host, { bench: (target, ms, reason) => benched.push(`${target.provider}/${target.model} ${ms} ${reason}`) });
    const summary = await session.runTurn("go", signal());
    expect(benched).toEqual(["alpha/alpha-model 120000 upstream"]);
    expect(host.notices()).toContainEqual({ kind: "retrying", reason: "stream_broken" });
    expect(answers(host.events()).map((origin) => origin.provider)).toEqual(["alpha", "beta"]);
    expect(session.history().filter((entry) => entry.role === "assistant").map((entry) => (entry.role === "assistant" ? entry.text : ""))).toEqual(["Done."]);
    expect(summary.stoppedBy).toBe("done");
  });

  it("a second break ends the turn with the error", async () => {
    const broken = errorAnswer({ kind: "stream_broken", partialText: "" });
    const transport = scriptedTransport([broken, broken]);
    const host = recordingHost();
    const session = await hostSession(project.root, transport, host);
    const summary = await session.runTurn("go", signal());
    expect(summary.stoppedBy).toBe("error");
    expect(host.events()).toContainEqual({ type: "error", error: { kind: "stream_broken", partialText: "" } });
  });
});

describe("§12.2 scenario 5: finish_reason length with a cut-off write_file", () => {
  it("never runs the call and tells the model why", async () => {
    const transport = scriptedTransport([
      toolAnswer("alpha", [{ name: "write_file", args: { path: "big.txt", content: "half of it" } }], { reason: "length" }),
      textAnswer("alpha", "I will write it in parts."),
    ]);
    const host = recordingHost();
    const session = await hostSession(project.root, transport, host);
    await session.runTurn("write a big file", signal());
    expect(await exists("big.txt")).toBe(false);
    expect(host.permissions()).toHaveLength(0);
    expect(toolResults(session)).toEqual([LENGTH_CUT_RESULT]);
    expect(host.notices()).toContainEqual({ kind: "length-cut", calls: 1 });
  });
});

describe("§12.2 scenario 6: malformed ×3 stops; identical ×3 gets a note, ×4 pauses", () => {
  it("three malformed answers in a row stop the turn naming the provider and model", async () => {
    const broken = toolAnswer("alpha", [{ name: "write_file", args: '{"path": "x.txt", "content": "unterminated' }]);
    const transport = scriptedTransport([broken, broken, broken, textAnswer("alpha", "never")]);
    const host = recordingHost();
    const session = await hostSession(project.root, transport, host);
    const summary = await session.runTurn("go", signal());
    expect(summary.stoppedBy).toBe("error");
    expect(transport.sends()).toBe(3);
    expect(host.events()).toContainEqual({ type: "error", error: { kind: "malformed", provider: "alpha", model: "alpha-model" } });
    expect(toolResults(session).every((content) => content.startsWith("Invalid arguments for write_file"))).toBe(true);
  });

  it("the same call with the same result 3 times gets a note; the 4th pauses with a question; Parar stops", async () => {
    const same = toolAnswer("alpha", [{ name: "read_file", args: { path: "src/a.ts", offset: 1 } }]);
    const reordered = toolAnswer("alpha", [{ name: "read_file", args: { offset: 1, path: "src/a.ts" } }]);
    const transport = scriptedTransport([same, reordered, same, reordered, textAnswer("alpha", "never")]);
    const host = recordingHost({ answer: () => ({ kind: "stop" }) });
    const session = await hostSession(project.root, transport, host);
    const summary = await session.runTurn("go", signal());
    expect(host.questions()).toEqual([{ kind: "repeating", tool: "read_file", times: 4 }]);
    expect(summary.stoppedBy).toBe("user");
    expect(transport.sends()).toBe(4);
    expect(toolResults(session)).toHaveLength(4);
    expect(toolResults(session)[2]).toContain("Same call, same result");
  });

  it("«Decirle algo» answers the repeated call with the note and continues", async () => {
    const same = toolAnswer("alpha", [{ name: "list_files", args: {} }]);
    const transport = scriptedTransport([same, same, same, same, textAnswer("alpha", "ok")]);
    const host = recordingHost({ answer: () => ({ kind: "tell", note: "look in src instead" }) });
    const session = await hostSession(project.root, transport, host);
    const summary = await session.runTurn("go", signal());
    expect(toolResults(session)[3]).toContain("look in src instead");
    expect(summary.stoppedBy).toBe("done");
  });

  it("the same call failing with the same error twice says to change approach", async () => {
    const missing = toolAnswer("alpha", [{ name: "read_file", args: { path: "nope.txt" } }]);
    const transport = scriptedTransport([missing, missing, textAnswer("alpha", "ok")]);
    const session = await hostSession(project.root, transport, recordingHost());
    await session.runTurn("go", signal());
    const results = toolResults(session);
    expect(results[0]).not.toContain(REPEATED_FAILURE_NOTE);
    expect(results[1]).toContain(REPEATED_FAILURE_NOTE);
  });
});

describe("repeated compiler diagnostics (loop detector, kept across continuations)", () => {
  const build = (command: string) => toolAnswer("alpha", [{ name: "run_command", args: { command } }]);
  const lastUser = (request: ChatRequest | undefined): string => {
    const users = (request?.messages ?? []).filter((message) => message.role === "user");
    return String(users.at(-1)?.content ?? "");
  };
  const compilerErrors = (host: ReturnType<typeof recordingHost>) =>
    host.notices().filter((notice) => notice.kind === "loop-detected" && notice.loopKind === "compiler-error");

  function compilerRunner() {
    let runs = 0;
    return {
      calls: () => [],
      run: async () => {
        runs += 1;
        const output = `[vite:esbuild] Transform failed with 1 error:\n/project/src/scene-${runs}.tsx:5:0: ERROR: Decorators are not valid here\n`;
        const timedOut = runs === 3;
        return { exitCode: timedOut ? null : 1, timedOut, interrupted: false, output, droppedBytes: 0, ms: runs * 160 };
      },
    };
  }

  it("flags a build loop despite different commands and locations and tells the model to change approach", async () => {
    const transport = scriptedTransport([build("npm run build"), build("npx vite build"), build("npm exec vite build"), textAnswer("alpha", "Fixed the decorator.")]);
    const host = recordingHost();
    const session = await hostSession(project.root, transport, host, { runner: compilerRunner() });
    expect(await session.runTurn("Compile it", signal())).toMatchObject({ stoppedBy: "done", requests: 4 });
    expect(compilerErrors(host)).toEqual([expect.objectContaining({ summary: expect.stringContaining("Decorators are not valid here") })]);
    expect(lastUser(transport.requests()[3])).toContain("Change the approach");
    const notes = session.history().filter((entry) => entry.role === "note");
    expect(notes).toEqual([expect.objectContaining({ role: "note", kind: "loop", loopKind: "compiler-error" })]);
    expect(session.history().some((entry) => entry.role === "user" && entry.text.includes("Loop Detector"))).toBe(false);
  });

  it("keeps the diagnostic across a reopened session's continuation but resets for a new task", async () => {
    const runner = compilerRunner();
    // stepCap 3: two builds, then the wrap-up request (no tools) ends the turn with a status report.
    const initial = await hostSession(project.root, scriptedTransport([build("npm run build"), build("npx vite build"), textAnswer("alpha", "Paused: both builds failed.")]), recordingHost(), { runner, stepCap: 3 });
    expect(await initial.runTurn("Render the video", signal())).toMatchObject({ stoppedBy: "step-cap" });
    const transport = scriptedTransport([build("npm exec vite build"), textAnswer("alpha", "Rewrote the decorator."), textAnswer("alpha", "Different task")]);
    const host = recordingHost();
    const next = await hostSession(project.root, transport, host, { runner, history: initial.history() });
    expect(await next.runTurn("Continúa.", signal())).toMatchObject({ stoppedBy: "done", requests: 2 });
    expect(compilerErrors(host)).toHaveLength(1);
    expect(lastUser(transport.requests()[1])).toContain("Change the approach");
    expect(await next.runTurn("Try a new component", signal())).toMatchObject({ stoppedBy: "done", requests: 1 });
    expect(compilerErrors(host)).toHaveLength(1);
  });

  it("keeps the detector across «sigue» in the same session", async () => {
    const transport = scriptedTransport([build("npm run build"), build("npx vite build"), textAnswer("alpha", "Paused."), build("npm exec vite build"), textAnswer("alpha", "ok")]);
    const host = recordingHost();
    const session = await hostSession(project.root, transport, host, { runner: compilerRunner(), stepCap: 3 });
    expect(await session.runTurn("Render the video", signal())).toMatchObject({ stoppedBy: "step-cap" });
    expect(compilerErrors(host)).toHaveLength(0);
    expect(await session.runTurn("sigue", signal())).toMatchObject({ stoppedBy: "done" });
    expect(compilerErrors(host)).toHaveLength(1);
  });
});

describe("§12.2 scenario 7: context 400 on every target", () => {
  it("prunes hard and retries once, then reports the error", async () => {
    // Read results above OMIT_MIN_CHARS: shorter ones are never omitted (premium cost F1).
    const lines = (name: string): string => Array.from({ length: 6 }, (_, n) => `export const ${name}${n} = "${"x".repeat(OMIT_MIN_CHARS)}";\n`).join("");
    for (const name of ["a", "b"]) await writeFile(join(project.root, `src/${name}.ts`), lines(name));
    const reads = ["src/a.ts", "src/b.ts", "src/a.ts", "src/b.ts"].map((path, i) => toolAnswer("alpha", [{ name: "read_file", args: { path, offset: i + 1 } }]));
    const overflow = errorAnswer({ kind: "http", status: 400, message: "This model's maximum context length is 8192 tokens" });
    const transport = scriptedTransport([...reads, textAnswer("alpha", "read"), overflow, overflow]);
    const host = recordingHost();
    const session = await hostSession(project.root, transport, host);
    await session.runTurn("read", signal());
    const summary = await session.runTurn("again", signal());
    expect(summary.stoppedBy).toBe("error");
    expect(host.notices()).toContainEqual({ kind: "retrying", reason: "context" });
    const contents = (index: number): readonly string[] => (transport.requests()[index]?.messages ?? []).flatMap((m) => (m.role === "tool" ? [m.content] : []));
    expect(contents(5).filter((content) => content === OMITTED_TOOL_RESULT)).toHaveLength(0);
    expect(contents(6).filter((content) => content === OMITTED_TOOL_RESULT)).toHaveLength(3);
    expect(transport.sends()).toBe(7);
  });
});

describe("§12.2 scenario 8: a text answer with code fences and no tools", () => {
  it("shows the notice, changes no file, and suggests /modelo after 2 such turns", async () => {
    const fenced = textAnswer("alpha", "Put this in a.ts:\n```ts\nexport const a = 2;\n```");
    const transport = scriptedTransport([fenced, fenced]);
    const host = recordingHost();
    const session = await hostSession(project.root, transport, host);
    await session.runTurn("change a to 2", signal());
    expect(host.notices()).toEqual([{ kind: "no-tools-used", provider: "alpha", served: undefined }]);
    expect(await readFile(project.path("src/a.ts"), "utf8")).toBe("export const a = 1;\n");
    await session.runTurn("please change it", signal());
    expect(host.notices().map((notice) => notice.kind)).toEqual(["no-tools-used", "no-tools-used", "suggest-model-switch"]);
  });
});

describe("§6.6 cancel and §5 deny", () => {
  it("Esc during a permission prompt answers every call and runs none", async () => {
    const controller = new AbortController();
    const transport = scriptedTransport([
      toolAnswer("alpha", [
        { name: "write_file", args: { path: "one.txt", content: "1" } },
        { name: "write_file", args: { path: "two.txt", content: "2" } },
      ]),
    ]);
    const host = recordingHost({
      permission: () => {
        controller.abort();
        return { kind: "allow" };
      },
    });
    const session = await hostSession(project.root, transport, host);
    const summary = await session.runTurn("go", controller.signal);
    expect(summary.stoppedBy).toBe("user");
    expect(toolResults(session)).toEqual([INTERRUPTED_RESULT, INTERRUPTED_RESULT]);
    expect(await exists("one.txt")).toBe(false);
  });

  it("Esc while waiting for the answer keeps every id answered", async () => {
    const controller = new AbortController();
    const transport = scriptedTransport([{ events: [servedEvent("alpha")], hang: true }]);
    const host = recordingHost();
    const session = await hostSession(project.root, transport, host);
    const pending = session.runTurn("go", controller.signal);
    setTimeout(() => controller.abort(), 10);
    const summary = await pending;
    expect(summary.stoppedBy).toBe("user");
    expect(session.history().map((entry) => entry.role)).toEqual(["user"]);
  });

  it("a deny with an empty note stops the turn; every call still gets a result", async () => {
    const transport = scriptedTransport([
      toolAnswer("alpha", [
        { name: "write_file", args: { path: "one.txt", content: "1" } },
        { name: "write_file", args: { path: "two.txt", content: "2" } },
      ]),
    ]);
    const host = recordingHost({ permission: () => ({ kind: "deny" }) });
    const session = await hostSession(project.root, transport, host);
    const summary = await session.runTurn("go", signal());
    expect(summary.stoppedBy).toBe("user");
    expect(toolResults(session)).toHaveLength(2);
    expect(host.permissions()).toHaveLength(1);
  });

  it("a deny with a note goes back to the model and the turn goes on", async () => {
    const transport = scriptedTransport([toolAnswer("alpha", [{ name: "write_file", args: { path: "one.txt", content: "1" } }]), textAnswer("alpha", "ok")]);
    const host = recordingHost({ permission: () => ({ kind: "deny", note: "use two.txt" }) });
    const session = await hostSession(project.root, transport, host);
    const summary = await session.runTurn("go", signal());
    expect(summary.stoppedBy).toBe("done");
    expect(toolResults(session)[0]).toContain("use two.txt");
  });

  it("«Sí, durante esta sesión» on a file prompt switches the mode to auto-edit", async () => {
    const transport = scriptedTransport([
      toolAnswer("alpha", [
        { name: "write_file", args: { path: "one.txt", content: "1" } },
        { name: "write_file", args: { path: "two.txt", content: "2" } },
      ]),
      textAnswer("alpha", "ok"),
    ]);
    const host = recordingHost({ permission: () => ({ kind: "allow-session" }) });
    const session = await hostSession(project.root, transport, host);
    await session.runTurn("go", signal());
    expect(session.mode()).toBe("auto-edit");
    expect(host.permissions()).toHaveLength(1);
    expect(await exists("two.txt")).toBe(true);
  });
});

describe("A15.6: [DONE] with no finish_reason", () => {
  it("runs the streamed calls when every argument parses as a JSON object", async () => {
    const transport = scriptedTransport([toolAnswer("alpha", [{ name: "read_file", args: { path: "src/a.ts" } }], { reason: "unknown" }), textAnswer("alpha", "ok")]);
    const session = await hostSession(project.root, transport, recordingHost());
    await session.runTurn("go", signal());
    expect(toolResults(session)[0]).toContain("export const a = 1;");
  });

  it("runs none of them when any argument does not parse, and reports a malformed answer", async () => {
    const transport = scriptedTransport([
      toolAnswer("alpha", [{ name: "read_file", args: { path: "src/a.ts" } }, { name: "read_file", args: '{"path": "src/b' }], { reason: "unknown" }),
      textAnswer("alpha", "ok"),
    ]);
    const session = await hostSession(project.root, transport, recordingHost());
    await session.runTurn("go", signal());
    expect(toolResults(session)).toEqual([UNKNOWN_FINISH_RESULT, UNKNOWN_FINISH_RESULT]);
  });
});
