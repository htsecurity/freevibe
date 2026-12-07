/**
 * A3 item 1: the session fallback chain (an in-memory gateway route per session), "retry with another
 * model" moving down the chain, and escalation to the stronger (architect) model for the rest of a turn.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startEmbeddedGateway } from "../src/agent/gateway/embedded.js";
import { createHostExecutor } from "../src/agent/exec/host-executor.js";
import { createAgentSession } from "../src/agent/loop.js";
import { createSessionRoute, type SessionRoute } from "../src/agent/session-route.js";
import type { AgentEvent, ChatRequest } from "../src/agent/types.js";
import {
  emptyAnswer, errorAnswer, fakeClock, hostSession, recordingHost, recordingRunner, scriptedTransport, servedEvent, TEST_SHELL, textAnswer, toolAnswer,
  type ScriptAnswer,
} from "./helpers/agent-fixtures.js";
import { chatJson, keysFor, replyJson, startMockUpstream, testCatalog, testConfig } from "./helpers/fixtures.js";
import { createTempProject, type TempProject } from "./helpers/temp-project.js";

let project: TempProject;
const cleanup: Array<() => Promise<void>> = [];

beforeEach(async () => {
  project = await createTempProject({ "src/a.ts": "export const a = 1;\n" });
});

afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
  await project.cleanup();
});

const signal = (): AbortSignal => new AbortController().signal;
const PRIMARY = "or/or-model";
const ALT = "or/alt-model";
const ARCHITECT = "or/arch-model";

interface FakeRoute {
  readonly route: SessionRoute;
  readonly registered: () => readonly (readonly string[])[];
}

function fakeRoute(): FakeRoute {
  let registered: readonly (readonly string[])[] = [];
  const route = createSessionRoute(
    { setSessionRoute: (_alias, models) => { registered = [...registered, models]; }, clearSessionRoute: () => undefined },
    (model) => (model === ARCHITECT ? [ALT] : [ALT, ARCHITECT]),
  );
  return { route, registered: () => registered };
}

const servedBy = (model: string, answer: ScriptAnswer): ScriptAnswer => ({
  ...answer,
  events: answer.events.map((event) => (event.type === "served" ? servedEvent("or", model) : event)),
});
const markup = (model: string): ScriptAnswer => servedBy(model, textAnswer("or", '<tool_call>{"name":"read_file"}</tool_call>'));
const malformed = (): ScriptAnswer => toolAnswer("or", [{ name: "read_file", args: "{" }], { reason: "unknown" });
const escalations = (events: readonly AgentEvent[]) =>
  events.flatMap((event) => (event.type === "notice" && event.notice.kind === "escalated" ? [event.notice] : []));

describe("session route", () => {
  it("sends the session alias, registered with the whole chain, instead of the bare model", async () => {
    const fake = fakeRoute();
    const transport = scriptedTransport([textAnswer("or", "hi")]);
    const session = await hostSession(project.root, transport, recordingHost(), { model: PRIMARY, route: fake.route });
    await session.runTurn("hello", signal());
    expect(transport.requests()[0]?.model).toMatch(/^freevibe\/session-\d+$/u);
    expect(fake.registered()).toEqual([[PRIMARY, ALT, ARCHITECT]]);
    expect(session.model()).toBe(PRIMARY);
  });

  it("«retry with another model» after a markup leak moves past the model that served it", async () => {
    const fake = fakeRoute();
    const transport = scriptedTransport([markup("or-model"), textAnswer("or", "ok")]);
    const host = recordingHost({ answer: (question) => (question.kind === "markup-leak" ? { kind: "retry-other-model" } : { kind: "stop" }) });
    const session = await hostSession(project.root, transport, host, { model: PRIMARY, route: fake.route });
    expect((await session.runTurn("go", signal())).stoppedBy).toBe("done");
    expect(fake.registered()).toEqual([[PRIMARY, ALT, ARCHITECT], [ALT, ARCHITECT]]);
  });

  it("«retry with another model» on the quota card moves to the next model too", async () => {
    const fake = fakeRoute();
    const transport = scriptedTransport([
      errorAnswer({ kind: "rate_limited", retryAfterMs: 600_000, attempts: [] }, { provider: "or" }),
      textAnswer("or", "ok"),
    ]);
    const host = recordingHost({ answer: (question) => (question.kind === "quota" ? { kind: "retry-other-model" } : { kind: "stop" }) });
    const session = await hostSession(project.root, transport, host, { model: PRIMARY, route: fake.route });
    expect((await session.runTurn("go", signal())).stoppedBy).toBe("done");
    expect(fake.registered()[1]).toEqual([ALT, ARCHITECT]);
  });

  it("a single-model chain is sent as the model itself", async () => {
    const route = createSessionRoute({ setSessionRoute: () => undefined, clearSessionRoute: () => undefined }, () => []);
    const transport = scriptedTransport([textAnswer("or", "hi")]);
    const session = await hostSession(project.root, transport, recordingHost(), { model: PRIMARY, route });
    await session.runTurn("hello", signal());
    expect(transport.requests()[0]?.model).toBe(PRIMARY);
  });
});

describe("escalation to the architect for the rest of the turn", () => {
  const options = (fake: FakeRoute) => ({ model: PRIMARY, route: fake.route, escalationModel: () => ARCHITECT });

  it("2 empty replies switch to the architect, show a notice and restore the model after the turn", async () => {
    const fake = fakeRoute();
    const transport = scriptedTransport([emptyAnswer("or"), emptyAnswer("or"), textAnswer("or", "done")]);
    const host = recordingHost();
    const session = await hostSession(project.root, transport, host, options(fake));
    expect((await session.runTurn("go", signal())).stoppedBy).toBe("done");
    expect(escalations(host.events())).toEqual([{ kind: "escalated", from: PRIMARY, to: ARCHITECT, reason: "empty" }]);
    expect(fake.registered().at(-1)).toEqual([ARCHITECT, ALT]);
    expect(session.model()).toBe(PRIMARY);
  });

  it("without a stronger model, 2 empty replies still end the turn with an error", async () => {
    const transport = scriptedTransport([emptyAnswer("or"), emptyAnswer("or")]);
    const session = await hostSession(project.root, transport, recordingHost(), { model: PRIMARY });
    expect((await session.runTurn("go", signal())).stoppedBy).toBe("error");
  });

  it("3 malformed tool calls switch to the architect instead of stopping", async () => {
    const fake = fakeRoute();
    const transport = scriptedTransport([malformed(), malformed(), malformed(), textAnswer("or", "fixed")]);
    const host = recordingHost();
    const session = await hostSession(project.root, transport, host, options(fake));
    expect((await session.runTurn("go", signal())).stoppedBy).toBe("done");
    expect(escalations(host.events())).toEqual([expect.objectContaining({ reason: "malformed", to: ARCHITECT })]);
    expect(fake.registered().at(-1)?.[0]).toBe(ARCHITECT);
  });

  it("the repeat guard's escalation signal switches models in a run nobody answers", async () => {
    const fake = fakeRoute();
    const same = toolAnswer("or", [{ name: "list_files", args: {} }]);
    const transport = scriptedTransport([same, same, same, same, textAnswer("or", "ok")]);
    let signals = 0;
    const host = { ...recordingHost(), autonomous: true, escalate: () => { signals += 1; } };
    const session = await hostSession(project.root, transport, host, options(fake));
    expect((await session.runTurn("go", signal())).stoppedBy).toBe("done");
    expect(signals).toBe(1);
    expect(escalations(host.events())).toEqual([expect.objectContaining({ reason: "repeat" })]);
    expect(fake.registered().at(-1)?.[0]).toBe(ARCHITECT);
  });

  it("a 2nd loop trigger switches to the architect instead of stopping as stuck", async () => {
    let runs = 0;
    const runner = {
      calls: () => [],
      run: async () => {
        runs += 1;
        return { exitCode: 1, timedOut: false, interrupted: false, output: `src/x-${runs}.ts:5:0: ERROR: Decorators are not valid here\n`, droppedBytes: 0, ms: 10 };
      },
    };
    const build = (n: number): ScriptAnswer => toolAnswer("or", [{ name: "run_command", args: { command: `npm run build -- --n=${n}` } }]);
    const fake = fakeRoute();
    const host = recordingHost();
    let builds = 0;
    // The coder keeps building; once the turn switched, the architect fixes it.
    const transport = scriptedTransport([], () => {
      if (escalations(host.events()).length > 0) return textAnswer("or", "fixed");
      builds += 1;
      return build(builds);
    });
    const session = await hostSession(project.root, transport, host, { ...options(fake), runner: { ...recordingRunner(), ...runner } });
    const summary = await session.runTurn("compile it", signal());
    const loops = host.notices().filter((notice) => notice.kind === "loop-detected");
    expect(loops.length).toBeGreaterThanOrEqual(2);
    expect(escalations(host.events())).toEqual([expect.objectContaining({ reason: "loop", to: ARCHITECT })]);
    expect(summary.stoppedBy).toBe("done");
    // A request was really sent to the architect after the switch.
    expect(fake.registered().at(-1)?.[0]).toBe(ARCHITECT);
  });
});

describe("the embedded gateway walks the session route", () => {
  it("an empty answer from model A on a provider with shared limits is retried on model B, no countdown", async () => {
    const upstream = await startMockUpstream((request, res) => {
      const model = String((request.body as { model?: unknown }).model);
      replyJson(res, 200, chatJson(model === "gamma-a" ? "" : "done by b", model));
    });
    cleanup.push(upstream.close);
    const catalog = testCatalog({ alpha: "http://127.0.0.1:9/v1", beta: "http://127.0.0.1:9/v1", gamma: upstream.url });
    const gateway = await startEmbeddedGateway({ load: async () => ({ catalog, config: testConfig(), keys: keysFor("GAMMA_API_KEY") }), usagePath: false });
    cleanup.push(gateway.close);
    const executor = await createHostExecutor({ root: project.root, shell: TEST_SHELL, providerEnvNames: [], secretValues: [], runner: recordingRunner().run });
    const host = recordingHost();
    const route = createSessionRoute(gateway, () => ["gamma/gamma-b"]);
    const session = await createAgentSession({
      executor, host, lang: "en", shell: TEST_SHELL, globalSecrets: [], transport: gateway.transport, upstream: gateway.upstream,
      bench: gateway.bench, clock: fakeClock(), model: "gamma/gamma-a", route,
    });
    const summary = await session.runTurn("go", signal());
    session.close();
    expect(summary.stoppedBy).toBe("done");
    expect(host.events().some((event) => event.type === "countdown")).toBe(false);
    expect(upstream.requests.map((request) => (request.body as { model?: unknown }).model)).toEqual(["gamma-a", "gamma-b"]);
    expect(host.notices()).toContainEqual(expect.objectContaining({ kind: "provider-switch", to: expect.objectContaining({ provider: "gamma", model: "gamma-b" }) }));
  });

  it("a benched primary in a session route falls through to the second candidate", async () => {
    const alpha = await startMockUpstream((_request, res) => replyJson(res, 200, chatJson("alpha")));
    const beta = await startMockUpstream((_request, res) => replyJson(res, 200, chatJson("beta")));
    cleanup.push(alpha.close, beta.close);
    const catalog = testCatalog({ alpha: alpha.url, beta: beta.url });
    const gateway = await startEmbeddedGateway({ load: async () => ({ catalog, config: testConfig(), keys: keysFor("ALPHA_API_KEY", "BETA_API_KEY") }), usagePath: false });
    cleanup.push(gateway.close);
    gateway.setSessionRoute("freevibe/session-test", ["alpha/alpha-coder", "beta/beta-coder"]);
    gateway.bench({ provider: "alpha", model: "alpha-coder" }, 60_000, "empty");
    const request: ChatRequest = { model: "freevibe/session-test", messages: [{ role: "user", content: "hi" }], stream: true };
    const text: string[] = [];
    for await (const event of gateway.transport.send(request, signal())) if (event.type === "text") text.push(event.text);
    expect(text.join("")).toBe("beta");
    expect(alpha.requests).toHaveLength(0);
    gateway.clearSessionRoute("freevibe/session-test");
    const after = await (async () => {
      for await (const event of gateway.transport.send(request, signal())) if (event.type === "error") return event.error.kind;
      return "ok";
    })();
    expect(after).not.toBe("ok");
  });
});
