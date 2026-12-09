/**
 * The service's input and type-ahead queue (web spec §1.4 "One activity per service" and F15; S3 unit
 * "one activity, queue drain and held-draft" and "a queued ! after a write comes back as a draft"), at
 * service level (S3-R1-01): input while another input is handled is queued, never run beside it; the
 * queue drains in order after a finished turn (slash commands too); after an unfinished turn everything
 * queued comes back as one `held-draft`; a queued host `!` typed before a write is held with every later
 * item. These are the service copies of tests/controller-one-activity-queue and controller-queued-shell-f15.
 */
import { describe, expect, it } from "vitest";
import { createAgentService, type AgentServiceDeps } from "../src/agent/service/agent-service.js";
import { TUI_CLIENT } from "../src/agent/service/prompt-broker.js";
import type { SeqEvent, ServiceEvent } from "../src/agent/service/service-event.js";
import type { TurnOutcome } from "../src/agent/service/type-ahead.js";
import type { Redactor } from "../src/agent/types.js";

const redactor: Redactor = { redact: (text) => text, redactCommandOutput: (text) => text, longestSecret: 0 };
const WEB = { id: "tab-1", kind: "web" } as const;

interface Rig {
  readonly service: ReturnType<typeof createAgentService>;
  /** Every input the dispatcher started, in order. */
  readonly ran: string[];
  /** The most inputs ever running at once. */
  readonly maxRunning: () => number;
  readonly frames: SeqEvent[];
  readonly local: ServiceEvent[];
  /** The tracker's write count the drain sees. */
  readonly write: () => void;
}

/**
 * `behaviour(text)` is what running that input does: a turn that ends with an outcome (and may write), or
 * a plain command. Each input waits a macrotask, so others can arrive while it runs.
 */
function rig(behaviour: (text: string, rig: { readonly service: ReturnType<typeof createAgentService>; readonly write: () => void }) => TurnOutcome | undefined = () => undefined, extra: Partial<AgentServiceDeps> = {}): Rig {
  const ran: string[] = [];
  let running = 0;
  let maxRunning = 0;
  let writes = 0;
  const local: ServiceEvent[] = [];
  const write = (): void => { writes += 1; };
  const service: ReturnType<typeof createAgentService> = createAgentService({
    scope: { kind: "project", pid: "p1" }, redactor: () => redactor, timeZone: "UTC",
    quotaFacts: (_question, at) => ({ model: "kilo/m", waitUntil: { at, basis: "freevibe" }, addKeySuggestions: [] }),
    local: { onServiceEvent: (event) => local.push(event) },
    drainFacts: () => ({ writes, shellOnHost: true }),
    dispatch: async (text) => {
      ran.push(text);
      running += 1;
      maxRunning = Math.max(maxRunning, running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      const outcome = behaviour(text, { service, write });
      running -= 1;
      if (outcome) service.endTurn(outcome);
    },
    ...extra,
  });
  const frames: SeqEvent[] = [];
  service.subscribe((frame) => frames.push(frame));
  return { service, ran, maxRunning: () => maxRunning, frames, local, write };
}

const FINISHED: TurnOutcome = { aborted: false, stoppedBy: "done" };
const held = (events: readonly ServiceEvent[]): unknown[] => events.filter((event) => event.type === "held-draft");

describe("input runs one at a time and the queue drains in order", () => {
  it("text sent while an input runs is queued, then drains in order after a finished turn (a slash command too)", async () => {
    const { service, ran, maxRunning, local } = rig((text) => (text.startsWith("/") ? undefined : FINISHED));
    expect(service.input("primera", TUI_CLIENT)).toEqual({ status: "started" });
    expect(service.input("segunda", WEB)).toEqual({ status: "queued", position: 1 });
    expect(service.input("/estado", TUI_CLIENT)).toEqual({ status: "queued", position: 2 });
    expect(service.queued()).toEqual(["segunda", "/estado"]);
    await service.idle();
    expect(ran).toEqual(["primera", "segunda", "/estado"]);
    expect(maxRunning()).toBe(1);
    expect(service.queued()).toEqual([]);
    expect(held(local)).toEqual([]);
  });

  it("queue frames show what waits, and an empty or blank input is refused", async () => {
    const { service, frames } = rig(() => FINISHED);
    expect(service.input("   ", TUI_CLIENT)).toEqual({ status: "refused", code: "empty" });
    service.input("a", TUI_CLIENT);
    service.input("b", TUI_CLIENT);
    await service.idle();
    const queues = frames.flatMap((frame) => (frame.e.type === "queue" ? [frame.e.items.map((item) => item.text)] : []));
    expect(queues).toEqual([["b"], []]);
  });

  it("idle() resolves at once when nothing runs", async () => {
    const { service, ran } = rig();
    await service.idle();
    expect(ran).toEqual([]);
  });
});

describe("after an unfinished turn the queue comes back as one draft", () => {
  for (const [name, outcome] of [
    ["Esc", { aborted: true }],
    ["a denied prompt", { aborted: false, stoppedBy: "user" }],
    ["an error", { aborted: false, threw: true }],
    ["a limit", { aborted: false, stoppedBy: "step-cap" }],
  ] as const) {
    it(`${name}: nothing queued is sent; held-draft carries it all, once`, async () => {
      const { service, ran, local, frames } = rig((text) => (text === "primera" ? outcome : FINISHED));
      service.input("primera", TUI_CLIENT);
      service.input("segunda", TUI_CLIENT);
      service.input("/estado", WEB);
      await service.idle();
      expect(ran).toEqual(["primera"]);
      expect(held(local)).toEqual([{ type: "held-draft", text: "segunda\n/estado", reason: "unfinished" }]);
      expect(held(frames.map((frame) => frame.e))).toHaveLength(1);
      expect(service.queued()).toEqual([]);
    });
  }
});

describe("F15: a queued host ! typed before the AI wrote is held", () => {
  it("the turn writes; the queued !npm test and every later item come back as a draft and do not run", async () => {
    const { service, ran, local } = rig((text, { write }) => {
      if (text === "arregla los tests") write();
      return text.startsWith("!") ? undefined : FINISHED;
    });
    service.input("arregla los tests", TUI_CLIENT);
    service.input("!npm test", TUI_CLIENT);
    service.input("y luego esto", TUI_CLIENT);
    await service.idle();
    expect(ran).toEqual(["arregla los tests"]);
    expect(held(local)).toEqual([{ type: "held-draft", text: "!npm test\ny luego esto", reason: "shell-after-write" }]);
  });

  it("text before the ! drains; a ! queued after the write runs", async () => {
    const { service, ran } = rig((text, { write, service: agent }) => {
      if (text === "escribe") { write(); agent.input("!npm test", TUI_CLIENT); }
      return text.startsWith("!") ? undefined : FINISHED;
    });
    service.input("escribe", TUI_CLIENT);
    service.input("antes", TUI_CLIENT);
    await service.idle();
    expect(ran).toEqual(["escribe", "antes", "!npm test"]);
  });

  it("in the sandbox a queued ! drains as before", async () => {
    let writes = 0;
    const { service, ran } = rig((text) => {
      if (text === "escribe") writes += 1;
      return text.startsWith("!") ? undefined : FINISHED;
    }, { drainFacts: () => ({ writes, shellOnHost: false }) });
    service.input("escribe", TUI_CLIENT);
    service.input("!npm test", TUI_CLIENT);
    await service.idle();
    expect(ran).toEqual(["escribe", "!npm test"]);
  });
});

describe("a failing input does not stop the service", () => {
  it("the error is reported as an info event and the queue still drains", async () => {
    const ran: string[] = [];
    const { service, local } = rig(undefined, {
      dispatch: async (text) => {
        ran.push(text);
        await new Promise((resolve) => setTimeout(resolve, 1));
        if (text === "falla") throw new Error("boom");
      },
    });
    service.input("falla", TUI_CLIENT);
    service.input("sigue", TUI_CLIENT);
    await service.idle();
    expect(ran).toEqual(["falla", "sigue"]);
    expect(local.filter((event) => event.type === "info")).toEqual([{ type: "info", tone: "error", text: { en: "boom", es: "boom" } }]);
  });

  it("after close() nothing more runs", async () => {
    const { service, ran } = rig(() => FINISHED);
    service.input("a", TUI_CLIENT);
    service.input("b", TUI_CLIENT);
    service.close();
    await service.idle();
    expect(ran).toEqual(["a"]);
    expect(service.input("c", TUI_CLIENT)).toEqual({ status: "refused", code: "closed" });
  });
});
