/**
 * One model for everything (spec 2026-12-11, Task 2): with `singleModel`, a model that fails after its
 * retries opens the `model-failed` question instead of ending the turn, and every retry goes to the same
 * model. Nobody is asked on an autonomous host, nor with the team on (a fallback route instead). Fake
 * transport and host, as agent-loop-scenarios.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isModelFailure } from "../src/agent/loop.js";
import type { AttemptSummary, LoopError, LoopQuestion } from "../src/agent/types.js";
import { emptyAnswer, errorAnswer, hostSession, recordingHost, scriptedTransport, textAnswer, toolAnswer, type HostScript } from "./helpers/agent-fixtures.js";
import { createTempProject, type TempProject } from "./helpers/temp-project.js";

let project: TempProject;
beforeEach(async () => {
  project = await createTempProject({ "a.txt": "hola\n" });
});
afterEach(async () => {
  await project.cleanup();
});

const signal = (): AbortSignal => new AbortController().signal;
const MODEL = "alpha/a";
const FAILED = errorAnswer({ kind: "all_failed", attempts: [{ provider: "alpha", model: "a", kind: "upstream", status: 502 }] });

function errorOf(kind: string): LoopError {
  switch (kind) {
    case "all_failed": return { kind: "all_failed", attempts: [] };
    case "no_providers": return { kind: "no_providers" };
    case "stall": return { kind: "stall" };
    case "stream_broken": return { kind: "stream_broken", partialText: "" };
    case "empty": return { kind: "empty", provider: "alpha", model: "a" };
    case "malformed": return { kind: "malformed", provider: "alpha", model: "a" };
    case "network": return { kind: "network", message: "gateway closed" };
    default: throw new Error(`no fixture for ${kind}`);
  }
}

const http = (status: number): LoopError => ({ kind: "http", status, message: "x" });

/** Answers model-failed with `answers` in turn, then stop; everything else as `rest` (default stop). */
function answering(answers: readonly string[], rest: HostScript["answer"] = () => ({ kind: "stop" })): HostScript {
  const queue = [...answers];
  return {
    answer: (question) => {
      if (question.kind !== "model-failed") return rest(question);
      const next = queue.shift();
      return next === "retry" ? { kind: "continue" } : next === "use-local" ? { kind: "use-local" } : { kind: "stop" };
    },
  };
}

const kinds = (questions: readonly LoopQuestion[]): string[] => questions.map((question) => question.kind);

describe("the model-failed question (single model, interactive host)", () => {
  it("with one model, all_failed asks model-failed instead of ending", async () => {
    const transport = scriptedTransport([FAILED]);
    const host = recordingHost(answering([]));
    const session = await hostSession(project.root, transport, host, { model: MODEL, singleModel: true });
    const summary = await session.runTurn("hola", signal());
    const asked = host.questions();
    expect(asked[0]).toMatchObject({ kind: "model-failed", model: "alpha/a", error: { kind: "all_failed" } });
    expect(summary.stoppedBy).toBe("error");
    expect(host.events()).toContainEqual(expect.objectContaining({ type: "error", error: expect.objectContaining({ kind: "all_failed" }) }));
  });

  it("answering retry resends to the same model every time", async () => {
    const transport = scriptedTransport([FAILED, FAILED, FAILED, textAnswer("alpha", "listo")]);
    const host = recordingHost(answering(["retry", "retry", "retry"]));
    const session = await hostSession(project.root, transport, host, { model: MODEL, singleModel: true });
    const summary = await session.runTurn("hola", signal());
    expect(summary.stoppedBy).toBe("done");
    expect(kinds(host.questions())).toEqual(["model-failed", "model-failed", "model-failed"]);
    expect(new Set(transport.requests().map((request) => request.model))).toEqual(new Set(["alpha/a"]));
    expect(transport.sends()).toBe(4);
  });

  it("a retry starts the retry budget again: an empty answer is retried once more before the next question", async () => {
    // empty → automatic retry → empty → question; retry → empty → automatic retry again → answer.
    const transport = scriptedTransport([emptyAnswer("alpha"), emptyAnswer("alpha"), emptyAnswer("alpha"), textAnswer("alpha", "listo")]);
    const host = recordingHost(answering(["retry"]));
    const benched: string[] = [];
    const session = await hostSession(project.root, transport, host, { model: MODEL, singleModel: true, bench: (target) => { benched.push(`${target.provider}/${target.model}`); } });
    const summary = await session.runTurn("hola", signal());
    expect(summary.stoppedBy).toBe("done");
    expect(kinds(host.questions())).toEqual(["model-failed"]);
    expect(host.questions()[0]).toMatchObject({ error: { kind: "empty" } });
    // With one model there is nothing to fall back to: the loop never benches it, so the retry reaches it.
    expect(benched).toEqual([]);
  });

  it("names a usable local model and never switches to it in the loop (use-local is the service's to apply)", async () => {
    const transport = scriptedTransport([FAILED, textAnswer("alpha", "listo")]);
    const host = recordingHost(answering(["use-local"]));
    const session = await hostSession(project.root, transport, host, { model: MODEL, singleModel: true, localModel: () => "local/fake-coder:7b" });
    const summary = await session.runTurn("hola", signal());
    expect(host.questions()[0]).toMatchObject({ kind: "model-failed", localModel: "local/fake-coder:7b" });
    expect(summary.stoppedBy).toBe("done");
    expect(transport.requests().map((request) => request.model)).toEqual(["alpha/a", "alpha/a"]);
    expect(session.model()).toBe("alpha/a");
  });

  it("the third malformed answer in a row asks too, and a retry goes on with the same model", async () => {
    const malformed = toolAnswer("alpha", [{ name: "read_file", args: "{not json" }], { reason: "unknown" });
    const transport = scriptedTransport([malformed, malformed, malformed, textAnswer("alpha", "listo")]);
    const host = recordingHost(answering(["retry"]));
    const session = await hostSession(project.root, transport, host, { model: MODEL, singleModel: true });
    const summary = await session.runTurn("hola", signal());
    expect(kinds(host.questions())).toEqual(["model-failed"]);
    expect(host.questions()[0]).toMatchObject({ error: { kind: "malformed" } });
    expect(summary.stoppedBy).toBe("done");
  });

  it("with one model, the markup-leak card offers another model instead of a retry that would reach the same one", async () => {
    const { questionCard } = await import("../src/agent/service/cards.js");
    const transport = scriptedTransport([textAnswer("alpha", '<tool_call>{"name":"read_file"}</tool_call>')]);
    const host = recordingHost();
    const session = await hostSession(project.root, transport, host, { model: MODEL, singleModel: true });
    await session.runTurn("hola", signal());
    const askedCard = host.questions().find((question) => question.kind === "markup-leak");
    expect(askedCard).toMatchObject({ kind: "markup-leak", single: true });
    if (askedCard === undefined || askedCard.kind !== "markup-leak") throw new Error("no markup-leak question");
    expect(questionCard(askedCard).options.map((option) => option.value)).toEqual(["pick-model", "stop"]);
  });
});

describe("single mode on a route the team-off session may hold (Privado, the local route)", () => {
  it("still benches the candidate that stalled, so the retry reaches the route's next one", async () => {
    const transport = scriptedTransport([errorAnswer({ kind: "stall" }, { provider: "local" }), textAnswer("local", "listo")]);
    const host = recordingHost(answering([]));
    const benched: string[] = [];
    const session = await hostSession(project.root, transport, host, {
      model: "freevibe/agent-private", singleModel: true, routeCandidates: () => ["local/a", "local/b"],
      bench: (target) => { benched.push(`${target.provider}/${target.model}`); },
    });
    const summary = await session.runTurn("hola", signal());
    expect(summary.stoppedBy).toBe("done");
    expect(benched.length).toBeGreaterThan(0);
  });

  it("never offers the failing model itself as the local one", async () => {
    const transport = scriptedTransport([FAILED]);
    const host = recordingHost(answering([]));
    const session = await hostSession(project.root, transport, host, { model: "local/fake-coder:7b", singleModel: true, localModel: () => "local/fake-coder:7b" });
    await session.runTurn("hola", signal());
    expect(host.questions()[0]).toMatchObject({ kind: "model-failed" });
    expect(host.questions()[0]).not.toHaveProperty("localModel");
  });

  it("no_providers on a route with nothing set up (Ollama off on Privado) ends with its message, no card", async () => {
    const transport = scriptedTransport([errorAnswer({ kind: "no_providers" })]);
    const host = recordingHost(answering(["retry"]));
    const session = await hostSession(project.root, transport, host, { model: "freevibe/agent-private", singleModel: true, routeCandidates: () => [] });
    const summary = await session.runTurn("hola", signal());
    expect(host.questions()).toEqual([]);
    expect(summary.stoppedBy).toBe("error");
    expect(transport.sends()).toBe(1);
  });

  it("no_providers on a model that is set up (a bare 503: busy) still asks", async () => {
    const transport = scriptedTransport([errorAnswer({ kind: "no_providers" })]);
    const host = recordingHost(answering([]));
    const session = await hostSession(project.root, transport, host, { model: MODEL, singleModel: true, routeCandidates: () => [MODEL] });
    await session.runTurn("hola", signal());
    expect(kinds(host.questions())).toEqual(["model-failed"]);
  });
});

describe("no question where nobody answers it, and none with the team on", () => {
  it("never asks on an autonomous host: the turn ends in error", async () => {
    const transport = scriptedTransport([FAILED]);
    const host = { ...recordingHost(answering(["retry"])), autonomous: true };
    const session = await hostSession(project.root, transport, host, { model: MODEL, singleModel: true });
    const summary = await session.runTurn("hola", signal());
    expect(host.questions()).toEqual([]);
    expect(summary.stoppedBy).toBe("error");
  });

  it("never asks with the team on (a route is set)", async () => {
    const transport = scriptedTransport([FAILED]);
    const host = recordingHost(answering(["retry"]));
    const route = { chain: (model: string) => [model, "beta/b"], register: () => "freevibe/session-test", release: () => undefined };
    const session = await hostSession(project.root, transport, host, { model: MODEL, route });
    const summary = await session.runTurn("hola", signal());
    expect(kinds(host.questions())).not.toContain("model-failed");
    expect(summary.stoppedBy).toBe("error");
  });

  it("a long 429 on an autonomous single-model host ends in error, not quota", async () => {
    const transport = scriptedTransport([errorAnswer({ kind: "rate_limited", retryAfterMs: 600_000, attempts: [] })]);
    const host = { ...recordingHost({ answer: (question) => (question.kind === "quota" && question.resetsAt !== undefined ? { kind: "wait-until", at: question.resetsAt } : { kind: "stop" }) }), autonomous: true };
    const session = await hostSession(project.root, transport, host, { model: MODEL, singleModel: true });
    const summary = await session.runTurn("hola", signal());
    expect(summary.stoppedBy).toBe("error");
    expect(host.questions()).toEqual([]);
    expect(host.events()).toContainEqual(expect.objectContaining({ type: "error", error: expect.objectContaining({ kind: "rate_limited" }) }));
  });

  it("a long 429 with the team on still asks the quota question and ends as quota", async () => {
    const transport = scriptedTransport([errorAnswer({ kind: "rate_limited", retryAfterMs: 600_000, attempts: [] })]);
    const host = { ...recordingHost(), autonomous: true };
    const session = await hostSession(project.root, transport, host, { model: MODEL });
    const summary = await session.runTurn("hola", signal());
    expect(summary.stoppedBy).toBe("quota");
  });
});

describe("a 429 made of setup benches (FR-b)", () => {
  const benched = (reason: string): AttemptSummary => ({ provider: "alpha", model: "a", kind: "cooldown", reason } as AttemptSummary);
  const limited = (attempts: readonly AttemptSummary[]) => errorAnswer({ kind: "rate_limited", retryAfterMs: 3_600_000, attempts });

  it.each(["auth", "not_found", "bad_request"])("single model, every target benched for %s: the turn ends with that setup error, no quota card", async (reason) => {
    const host = recordingHost();
    const session = await hostSession(project.root, scriptedTransport([limited([benched(reason)])]), host, { model: MODEL, singleModel: true });
    const summary = await session.runTurn("hola", signal());
    expect(summary.stoppedBy).toBe("error");
    expect(host.questions()).toEqual([]);
    expect(host.events()).toContainEqual(expect.objectContaining({ type: "error", error: { kind: "all_failed", attempts: [{ provider: "alpha", model: "a", kind: reason, reason }] } }));
  });

  it("a real limit among the attempts, or a bench for another reason, still asks the quota question", async () => {
    for (const attempts of [[benched("not_found"), { provider: "beta", model: "b", kind: "rate_limited", status: 429 } as AttemptSummary], [benched("upstream")], [{ provider: "alpha", model: "a", kind: "cooldown" } as AttemptSummary]]) {
      const host = recordingHost();
      const session = await hostSession(project.root, scriptedTransport([limited(attempts)]), host, { model: MODEL, singleModel: true });
      await session.runTurn("hola", signal());
      expect(kinds(host.questions())).toEqual(["quota"]);
    }
  });

  it("with the team on a setup bench still asks the quota question (unchanged)", async () => {
    const host = recordingHost();
    const session = await hostSession(project.root, scriptedTransport([limited([benched("auth")])]), host, { model: MODEL });
    await session.runTurn("hola", signal());
    expect(kinds(host.questions())).toEqual(["quota"]);
  });
});

describe("the single-model quota question", () => {
  it("says single and names the local model; use-local never moves the loop to the local route", async () => {
    const transport = scriptedTransport([errorAnswer({ kind: "rate_limited", retryAfterMs: 600_000, attempts: [] }), textAnswer("alpha", "listo")]);
    const host = recordingHost({ answer: (question) => (question.kind === "quota" ? { kind: "use-local" } : { kind: "stop" }) });
    const session = await hostSession(project.root, transport, host, { model: MODEL, singleModel: true, localAvailable: () => true, localModel: () => "local/fake-coder:7b" });
    const summary = await session.runTurn("hola", signal());
    expect(host.questions()[0]).toMatchObject({ kind: "quota", single: true, localModel: "local/fake-coder:7b" });
    expect(summary.stoppedBy).toBe("done");
    expect(transport.requests().map((request) => request.model)).toEqual(["alpha/a", "alpha/a"]);
  });
});

describe("isModelFailure", () => {
  it.each(["all_failed", "no_providers", "stall", "stream_broken", "empty", "malformed"])("%s counts as a model failure", (kind) => {
    expect(isModelFailure(errorOf(kind))).toBe(true);
  });

  const attempt = (kind: AttemptSummary["kind"], status?: number): AttemptSummary => ({ provider: "alpha", model: "a", kind, ...(status === undefined ? {} : { status }) });

  it("all_failed on a configuration problem (key rejected, model withdrawn, request or key refused) is not a model failure", () => {
    expect(isModelFailure({ kind: "all_failed", attempts: [attempt("auth", 401)] })).toBe(false);
    expect(isModelFailure({ kind: "all_failed", attempts: [attempt("not_found", 404)] })).toBe(false);
    expect(isModelFailure({ kind: "all_failed", attempts: [attempt("bad_request", 400), attempt("no_key")] })).toBe(false);
    // A benched attempt says nothing about why: the rest decide.
    expect(isModelFailure({ kind: "all_failed", attempts: [attempt("cooldown"), attempt("auth", 403)] })).toBe(false);
  });

  it("all_failed with any attempt the model itself failed still counts, and so does one with only benched attempts", () => {
    expect(isModelFailure({ kind: "all_failed", attempts: [attempt("auth", 401), attempt("upstream", 502)] })).toBe(true);
    expect(isModelFailure({ kind: "all_failed", attempts: [attempt("timeout")] })).toBe(true);
    expect(isModelFailure({ kind: "all_failed", attempts: [attempt("cooldown")] })).toBe(true);
  });

  it.each([[401, "auth"], [404, "not_found"]] as const)("an upstream %i (all_failed, %s) ends the single-model turn with its message: no card, no retry", async (status, kind) => {
    const transport = scriptedTransport([errorAnswer({ kind: "all_failed", attempts: [attempt(kind, status)] })]);
    const host = recordingHost(answering(["retry"]));
    const session = await hostSession(project.root, transport, host, { model: MODEL, singleModel: true });
    const summary = await session.runTurn("hola", signal());
    expect(host.questions()).toEqual([]);
    expect(summary.stoppedBy).toBe("error");
    expect(transport.sends()).toBe(1);
    expect(host.events()).toContainEqual(expect.objectContaining({ type: "error", error: expect.objectContaining({ kind: "all_failed" }) }));
  });

  it("an http 401 is not a model failure; an http 503 is", () => {
    expect([isModelFailure(http(401)), isModelFailure(http(503))]).toEqual([false, true]);
  });

  it("a context overflow is not a model failure (the loop shrinks the request instead)", () => {
    expect(isModelFailure({ kind: "http", status: 413, message: "too large" })).toBe(false);
    expect(isModelFailure({ kind: "http", status: 400, message: "This model's maximum context length is 8192 tokens" })).toBe(false);
  });

  it("network (freevibe's own gateway, or the local no-tools refusal) is not a model failure: the turn ends with its message", async () => {
    expect(isModelFailure(errorOf("network"))).toBe(false);
    expect(isModelFailure({ kind: "rate_limited", attempts: [] })).toBe(false);
    const transport = scriptedTransport([errorAnswer({ kind: "network", message: "gateway closed" })]);
    const host = recordingHost(answering(["retry"]));
    const session = await hostSession(project.root, transport, host, { model: MODEL, singleModel: true });
    const summary = await session.runTurn("hola", signal());
    expect(host.questions()).toEqual([]);
    expect(summary.stoppedBy).toBe("error");
  });
});
