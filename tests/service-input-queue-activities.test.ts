/**
 * The input queue against activities that are not the input's own (S3-R2-01; web spec §1.4 "One activity
 * per service", abort() "…; queue held"): the dispatcher runs each input through runActivity, as the TUI's
 * turn and `!` do. A restart asked for mid-turn runs after the turn and the queued input after the restart;
 * input sent during a restart that ran at once, or during an activity a client ran directly, drains once
 * that activity ends; a newer input never overtakes an older queued one; abort() holds the queue whatever
 * the activity (Esc during a `!` with a message queued).
 */
import { describe, expect, it } from "vitest";
import { createAgentService } from "../src/agent/service/agent-service.js";
import { TUI_CLIENT } from "../src/agent/service/prompt-broker.js";
import type { ServiceEvent } from "../src/agent/service/service-event.js";
import type { Redactor } from "../src/agent/types.js";

const redactor: Redactor = { redact: (text) => text, redactCommandOutput: (text) => text, longestSecret: 0 };
const WEB = { id: "tab-1", kind: "web" } as const;
const tick = (ms = 5): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

interface Rig {
  readonly service: ReturnType<typeof createAgentService>;
  readonly ran: string[];
  readonly completed: string[];
  readonly local: ServiceEvent[];
  readonly restarts: () => number;
  /** Ends the turn of the input "primera", which waits until then. */
  readonly release: () => void;
}

/** Like controller.turn and controller.shell: a `!` is the "shell" activity, text is a "turn" then endTurn. */
function rig(): Rig {
  const ran: string[] = [];
  const completed: string[] = [];
  const local: ServiceEvent[] = [];
  let restarts = 0;
  let releaseTurn: () => void = () => undefined;
  const service: ReturnType<typeof createAgentService> = createAgentService({
    scope: { kind: "project", pid: "p1" }, redactor: () => redactor, timeZone: "UTC",
    quotaFacts: (_question, at) => ({ model: "m", waitUntil: { at, basis: "freevibe" }, addKeySuggestions: [] }),
    local: { onServiceEvent: (event) => local.push(event) },
    drainFacts: () => ({ writes: 0, shellOnHost: true }),
    sessions: {
      root: "/tmp/x", chatOnly: false,
      open: async () => undefined,
      current: () => ({ id: "s1", history: [] }),
      store: () => ({ resume: async () => ({ ok: false, reason: "not-found" }), list: async () => [] }),
      restart: async () => { restarts += 1; await tick(20); },
    },
    dispatch: async (text) => {
      ran.push(text);
      if (text.startsWith("!")) {
        await service.runActivity("shell", (signal) => new Promise<void>((resolve) => { signal.addEventListener("abort", () => resolve()); }));
        return;
      }
      let aborted = false;
      try {
        await service.runActivity("turn", async (signal) => {
          if (text === "primera") await new Promise<void>((resolve) => { releaseTurn = resolve; });
          else await tick();
          aborted = signal.aborted;
        });
        completed.push(text);
      } finally {
        service.endTurn({ aborted, stoppedBy: "done" });
      }
    },
  });
  return { service, ran, completed, local, restarts: () => restarts, release: () => releaseTurn() };
}

const infos = (events: readonly ServiceEvent[]): unknown[] => events.filter((event) => event.type === "info");
const held = (events: readonly ServiceEvent[]): unknown[] => events.filter((event) => event.type === "held-draft");

describe("a restart and the queue", () => {
  it("a restart asked for mid-turn runs after the turn; the input queued during the turn runs after the restart", async () => {
    const r = rig();
    expect(r.service.input("primera", TUI_CLIENT)).toEqual({ status: "started" });
    await tick();
    expect(r.service.input("segunda", WEB)).toEqual({ status: "queued", position: 1 });
    expect(r.service.requestRestart("providers")).toBe("after-turn");
    r.release();
    await r.service.idle();
    await r.service.restarted();
    expect(r.completed).toEqual(["primera", "segunda"]);
    expect(r.restarts()).toBe(1);
    expect(infos(r.local)).toEqual([]);
    expect(r.service.queued()).toEqual([]);
  });

  it("input sent during a restart that ran at once waits for it, then drains", async () => {
    const r = rig();
    expect(r.service.requestRestart("providers")).toBe("now");
    expect(r.service.input("durante", WEB)).toEqual({ status: "queued", position: 1 });
    await r.service.idle();
    expect(r.ran).toEqual(["durante"]);
    expect(r.completed).toEqual(["durante"]);
    expect(r.service.queued()).toEqual([]);
    expect(infos(r.local)).toEqual([]);
  });
});

describe("an activity a client ran directly and the queue", () => {
  it("what was queued during it drains when it ends, and a newer input never overtakes it", async () => {
    const r = rig();
    let releaseCompact: () => void = () => undefined;
    const compact = r.service.runActivity("compact", () => new Promise<void>((resolve) => { releaseCompact = resolve; }));
    expect(r.service.input("encolada", WEB)).toEqual({ status: "queued", position: 1 });
    releaseCompact();
    await compact;
    expect(r.service.input("nueva", WEB).status).toBe("queued");
    await r.service.idle();
    expect(r.ran).toEqual(["encolada", "nueva"]);
    expect(infos(r.local)).toEqual([]);
  });

  it("input queued while nothing drains is not overtaken either (queue not empty: the new one waits)", async () => {
    const r = rig();
    let releaseCompact: () => void = () => undefined;
    const compact = r.service.runActivity("compact", () => new Promise<void>((resolve) => { releaseCompact = resolve; }));
    r.service.input("uno", WEB);
    r.service.input("dos", TUI_CLIENT);
    releaseCompact();
    await compact;
    await r.service.drainQueued();
    expect(r.ran).toEqual(["uno", "dos"]);
  });
});

describe("abort() holds the queue whatever the activity", () => {
  it("Esc during a `!` with a message queued: the message is not run; it comes back as one held draft", async () => {
    const r = rig();
    expect(r.service.input("!sleep 100", TUI_CLIENT)).toEqual({ status: "started" });
    await tick();
    expect(r.service.input("borra todo lo de ayer", WEB).status).toBe("queued");
    r.service.abort();
    await r.service.idle();
    expect(r.ran).toEqual(["!sleep 100"]);
    expect(held(r.local)).toEqual([{ type: "held-draft", text: "borra todo lo de ayer", reason: "unfinished" }]);
  });

  it("input queued after Esc but before the aborted activity ends is held too", async () => {
    const r = rig();
    r.service.input("!sleep 100", TUI_CLIENT);
    await tick();
    r.service.input("antes", WEB);
    // The shell resolves on abort in a later microtask: "después" arrives while it unwinds.
    r.service.abort();
    r.service.input("después", WEB);
    await r.service.idle();
    expect(r.ran).toEqual(["!sleep 100"]);
    expect(held(r.local)).toEqual([{ type: "held-draft", text: "antes\ndespués", reason: "unfinished" }]);
  });

  it("Esc during a turn still holds the queue once", async () => {
    const r = rig();
    r.service.input("primera", TUI_CLIENT);
    await tick();
    r.service.input("segunda", WEB);
    r.service.abort();
    r.release();
    await r.service.idle();
    expect(r.ran).toEqual(["primera"]);
    expect(held(r.local)).toEqual([{ type: "held-draft", text: "segunda", reason: "unfinished" }]);
  });
});
