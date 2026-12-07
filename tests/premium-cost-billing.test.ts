/**
 * Premium cost review B-2 and B-7: requests the provider charges for but the loop did not bill.
 * - B-2: the summary request (/compactar and the automatic one at 0.7 L) is a full paid request.
 * - B-7: a stream that breaks, stalls or is aborted after the provider served it was charged for its prompt.
 * Requests that never reached a provider (no `served` event: a 429, an http error, a network error) stay free.
 * - Recheck R-3: both also emit `request-done`, so /estadisticas rows, request count and savings match the meter.
 * - Recheck R-7: an advisor consult (ask_advisor, loop advisors) the provider served but did not finish is billed the same way.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSpendMeter, type CallUsage } from "../src/agent/spend.js";
import { SessionStatsTracker } from "../src/agent/stats.js";
import { consultAdvisor } from "../src/agent/tools/advisor.js";
import type { AgentEvent, ChatEvent, TransportError } from "../src/agent/types.js";
import { errorAnswer, hostSession, recordingHost, scriptedTransport, servedEvent, textAnswer, type ScriptAnswer } from "./helpers/agent-fixtures.js";
import { createTempProject, type TempProject } from "./helpers/temp-project.js";

const signal = (): AbortSignal => new AbortController().signal;

/** The free check's probe (spend.ts pricedFree): one token in and one out, priced only for its sign. */
const isFreeProbe = (usage: CallUsage): boolean => usage.promptTokens === 1 && usage.completionTokens === 1 && usage.cachedTokens === 0;

/** A cost function that charges $1 per request and records what it was asked to price (free-check probes aside). */
function recordingCost(): { readonly costOf: (usage: CallUsage) => number; readonly calls: () => readonly CallUsage[] } {
  let calls: readonly CallUsage[] = [];
  return {
    costOf: (usage) => {
      if (!isFreeProbe(usage)) calls = [...calls, usage];
      return 1;
    },
    calls: () => calls,
  };
}

/** Served by `provider`, some text, then the error (no finish). */
function servedThenError(provider: string, text: string, error: TransportError): ScriptAnswer {
  const events: ChatEvent[] = [servedEvent(provider), { type: "text", text }, { type: "error", error }];
  return { events };
}

describe("B-2: summary requests are billed", () => {
  let project: TempProject;
  beforeEach(async () => {
    project = await createTempProject({ "a.txt": "a\n" });
  });
  afterEach(async () => {
    await project.cleanup();
  });

  it("compact() bills its paid request", async () => {
    const cost = recordingCost();
    const meter = createSpendMeter();
    const transport = scriptedTransport([textAnswer("alpha", "first answer"), textAnswer("alpha", "Objective: summary of the work")]);
    const session = await hostSession(project.root, transport, recordingHost(), { spend: meter, costOf: cost.costOf });
    await session.runTurn("hi", signal());
    expect(meter.spent()).toBe(1);
    expect(await session.compact(signal())).toBe(true);
    expect(transport.requests()).toHaveLength(2);
    expect(meter.spent()).toBe(2);
    expect(cost.calls()[1]).toMatchObject({ provider: "alpha", promptTokens: 100, completionTokens: 10 });
  });

  it("a summary that comes back empty was still charged", async () => {
    const cost = recordingCost();
    const meter = createSpendMeter();
    const empty: ScriptAnswer = { events: [servedEvent("alpha"), { type: "finish", reason: "stop", text: "", toolCalls: [] }] };
    const transport = scriptedTransport([textAnswer("alpha", "first answer"), empty]);
    const session = await hostSession(project.root, transport, recordingHost(), { spend: meter, costOf: cost.costOf });
    await session.runTurn("hi", signal());
    expect(await session.compact(signal())).toBe(false);
    expect(meter.spent()).toBe(2);
    // No usage from the provider: the prompt is the request's estimate.
    expect(cost.calls()[1]?.promptTokens).toBeGreaterThan(0);
  });
});

describe("B-7: served but unfinished requests are billed", () => {
  let project: TempProject;
  beforeEach(async () => {
    project = await createTempProject({ "a.txt": "a\n" });
  });
  afterEach(async () => {
    await project.cleanup();
  });

  it("a broken stream after partial text, then a good retry: both requests are billed", async () => {
    const cost = recordingCost();
    const meter = createSpendMeter();
    const partial = "x".repeat(400);
    const transport = scriptedTransport([servedThenError("alpha", partial, { kind: "stream_broken", partialText: partial }), textAnswer("alpha", "done")]);
    const session = await hostSession(project.root, transport, recordingHost(), { spend: meter, costOf: cost.costOf });
    await session.runTurn("hi", signal());
    expect(transport.requests()).toHaveLength(2);
    expect(meter.spent()).toBe(2);
    const broken = cost.calls()[0];
    expect(broken).toMatchObject({ provider: "alpha", completionTokens: 100, cachedTokens: 0 });
    expect(broken?.promptTokens).toBeGreaterThan(0);
    expect(broken?.costUsd).toBeUndefined();
  });

  it("a stall or an abort (Esc) after the provider served the request is billed", async () => {
    for (const error of [{ kind: "stall" }, { kind: "aborted" }] as const) {
      const cost = recordingCost();
      const meter = createSpendMeter();
      const transport = scriptedTransport([servedThenError("alpha", "part", error)], textAnswer("alpha", "done"));
      const session = await hostSession(project.root, transport, recordingHost(), { spend: meter, costOf: cost.costOf });
      await session.runTurn("hi", signal());
      expect(meter.spent(), error.kind).toBe(transport.requests().length);
      expect(cost.calls()[0]?.provider).toBe("alpha");
    }
  });

  it("errors before any provider served the request are not billed", async () => {
    const errors: readonly TransportError[] = [
      { kind: "rate_limited", retryAfterMs: 1_000, attempts: [] },
      { kind: "http", status: 500, message: "upstream failed" },
      { kind: "stream_broken", partialText: "" },
      { kind: "network", message: "down" },
    ];
    for (const error of errors) {
      const cost = recordingCost();
      const meter = createSpendMeter();
      const transport = scriptedTransport([errorAnswer(error), textAnswer("alpha", "done")]);
      const session = await hostSession(project.root, transport, recordingHost(), { spend: meter, costOf: cost.costOf });
      await session.runTurn("hi", signal());
      const finished = transport.requests().length >= 2 ? 1 : 0;
      expect(meter.spent(), error.kind).toBe(finished);
    }
  });
});

type RequestDone = Extract<AgentEvent, { type: "request-done" }>;
const requestsDone = (events: readonly AgentEvent[]): readonly RequestDone[] => events.flatMap((event) => (event.type === "request-done" ? [event] : []));

/** The /estadisticas request count after replaying the session's events. */
function statsRequests(events: readonly AgentEvent[]): number {
  const stats = new SessionStatsTracker(0);
  for (const event of events) stats.observeEvent(event);
  return stats.snapshot({ now: 0, effort: "medium" }).totalRequests;
}

describe("R-3: every billed request is a request-done event", () => {
  let project: TempProject;
  beforeEach(async () => {
    project = await createTempProject({ "a.txt": "a\n" });
  });
  afterEach(async () => {
    await project.cleanup();
  });

  it("a summary emits request-done with what it billed", async () => {
    const cost = recordingCost();
    const host = recordingHost();
    const noUsage: ScriptAnswer = { events: [servedEvent("alpha"), { type: "finish", reason: "stop", text: "Objective: summary", toolCalls: [] }] };
    const transport = scriptedTransport([textAnswer("alpha", "first answer"), noUsage]);
    const session = await hostSession(project.root, transport, host, { spend: createSpendMeter(), costOf: cost.costOf });
    await session.runTurn("hi", signal());
    expect(await session.compact(signal())).toBe(true);
    const done = requestsDone(host.events());
    expect(done).toHaveLength(cost.calls().length);
    expect(done[1]).toMatchObject({ origin: { provider: "alpha" }, estimated: true, promptTokens: cost.calls()[1]?.promptTokens, completionTokens: cost.calls()[1]?.completionTokens });
    expect(statsRequests(host.events())).toBe(2);
  });

  it("a summary with the provider's usage is not marked estimated", async () => {
    const host = recordingHost();
    const transport = scriptedTransport([textAnswer("alpha", "first answer"), textAnswer("alpha", "Objective: summary")]);
    const session = await hostSession(project.root, transport, host, { spend: createSpendMeter(), costOf: () => 1 });
    await session.runTurn("hi", signal());
    await session.compact(signal());
    expect(requestsDone(host.events())[1]).toMatchObject({ estimated: false, promptTokens: 100 });
  });

  it("a served stream that broke emits an estimated request-done with no cache credit, like its bill", async () => {
    const cost = recordingCost();
    const host = recordingHost();
    const partial = "x".repeat(400);
    const transport = scriptedTransport([servedThenError("alpha", partial, { kind: "stream_broken", partialText: partial }), textAnswer("alpha", "done")]);
    const session = await hostSession(project.root, transport, host, { spend: createSpendMeter(), costOf: cost.costOf });
    await session.runTurn("hi", signal());
    const done = requestsDone(host.events());
    expect(done).toHaveLength(2);
    expect(done[0]).toMatchObject({ origin: { provider: "alpha" }, estimated: true, cachedTokens: 0, completionTokens: 100, promptTokens: cost.calls()[0]?.promptTokens });
    expect(statsRequests(host.events())).toBe(2);
  });

  it("errors before any provider served the request emit nothing", async () => {
    const host = recordingHost();
    const transport = scriptedTransport([errorAnswer({ kind: "http", status: 500, message: "upstream failed" })]);
    const session = await hostSession(project.root, transport, host, { spend: createSpendMeter(), costOf: () => 1 });
    await session.runTurn("hi", signal());
    expect(requestsDone(host.events())).toHaveLength(0);
  });
});

describe("R-7: an advisor consult the provider served but did not finish is billed", () => {
  const consult = async (events: readonly ChatEvent[]): Promise<{ readonly calls: readonly CallUsage[]; readonly spent: number; readonly ok: boolean }> => {
    const cost = recordingCost();
    const meter = createSpendMeter();
    const result = await consultAdvisor({
      transport: scriptedTransport([{ events: [...events] }]),
      model: "alpha/advisor",
      question: "why does the test fail?",
      context: "c".repeat(4_000),
      signal: signal(),
      billing: { meter, costOf: cost.costOf },
    });
    return { calls: cost.calls(), spent: meter.spent(), ok: result.ok };
  };

  it("served, then a broken stream, a stall or an abort: the prompt estimate at full price and the partial text", async () => {
    const partial = "x".repeat(400);
    const errors: readonly TransportError[] = [{ kind: "stream_broken", partialText: partial }, { kind: "stall" }, { kind: "aborted" }];
    for (const error of errors) {
      const { calls, spent, ok } = await consult([servedEvent("alpha", "advisor-1"), { type: "text", text: partial }, { type: "error", error }]);
      expect(ok, error.kind).toBe(false);
      expect(spent, error.kind).toBe(1);
      expect(calls[0], error.kind).toMatchObject({ provider: "alpha", model: "advisor-1", completionTokens: 100, cachedTokens: 0 });
      expect(calls[0]?.promptTokens, error.kind).toBeGreaterThan(1_000);
      expect(calls[0]?.costUsd, error.kind).toBeUndefined();
    }
  });

  it("a non-streaming consult that breaks bills its partialText as output", async () => {
    const { calls } = await consult([servedEvent("alpha", "advisor-1"), { type: "error", error: { kind: "stream_broken", partialText: "y".repeat(800) } }]);
    expect(calls[0]?.completionTokens).toBe(200);
  });

  it("served, then the stream just ends: billed like a broken stream", async () => {
    const { calls, spent } = await consult([servedEvent("alpha", "advisor-1"), { type: "text", text: "half" }]);
    expect(spent).toBe(1);
    expect(calls[0]).toMatchObject({ provider: "alpha", cachedTokens: 0 });
  });

  it("errors before any provider served the consult are not billed", async () => {
    const errors: readonly TransportError[] = [
      { kind: "rate_limited", retryAfterMs: 1_000, attempts: [] },
      { kind: "http", status: 500, message: "upstream failed" },
      { kind: "stream_broken", partialText: "" },
    ];
    for (const error of errors) {
      const { spent } = await consult([{ type: "error", error }]);
      expect(spent, error.kind).toBe(0);
    }
    // Served but a plain http error afterwards (not a stream the provider charged for) stays free, like the loop.
    expect((await consult([servedEvent("alpha"), { type: "error", error: { kind: "http", status: 500, message: "x" } }])).spent).toBe(0);
  });
});
