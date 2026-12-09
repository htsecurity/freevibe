/**
 * An input the queue answered `started` owns the activity slot (S3-R3-01; web spec §1.4 "One activity per
 * service", abort() "…; queue held"). Its dispatcher may await first (the TUI records history and reads
 * attachments before its turn), and in that window:
 *  - an activity a client runs directly is refused with ActivityBusyError (running "input"): the input is
 *    neither lost nor overtaken; the input's own activities still run;
 *  - a restart another client asks for waits until the input is done ('after-turn'), even when the input
 *    never runs an activity; the input's own restart (a slash command that awaits restarted()) runs now;
 *  - abort() stops the input: nothing it asks for afterwards runs (ActivityAbortedError) and the queue is held.
 */
import { describe, expect, it } from "vitest";
import { ActivityAbortedError, ActivityBusyError } from "../src/agent/service/activity.js";
import { createAgentService } from "../src/agent/service/agent-service.js";
import type { ServiceEvent } from "../src/agent/service/service-event.js";
import type { Redactor } from "../src/agent/types.js";

const redactor: Redactor = { redact: (text) => text, redactCommandOutput: (text) => text, longestSecret: 0 };
const WEB = { id: "tab-1", kind: "web" } as const;
const tick = (ms = 5): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

type Step = (service: ReturnType<typeof createAgentService>, text: string) => Promise<void>;

/** Like the TUI's run-loop body: an await (history.record, attachments), then `step`. */
function rig(step: Step) {
  const errors: unknown[] = [];
  const events: ServiceEvent[] = [];
  let restarts = 0;
  const service: ReturnType<typeof createAgentService> = createAgentService({
    scope: { kind: "project", pid: "p1" }, redactor: () => redactor, timeZone: "UTC",
    quotaFacts: (_q, at) => ({ model: "m", waitUntil: { at, basis: "freevibe" }, addKeySuggestions: [] }),
    local: { onServiceEvent: (event) => events.push(event) },
    drainFacts: () => ({ writes: 0, shellOnHost: true }),
    sessions: {
      root: "/tmp/p", chatOnly: false, open: async () => undefined,
      current: () => ({ id: "s1", history: [] }),
      store: () => ({ resume: async () => ({ ok: false, reason: "not-found" }), list: async () => [] }),
      restart: async () => { restarts += 1; await tick(); },
    },
    dispatch: async (text) => {
      try {
        await tick(10);
        await step(service, text);
      } catch (error: unknown) {
        errors.push(error);
      }
    },
  });
  return { service, errors, events, restarts: () => restarts };
}

/** A turn: the one activity, then endTurn with how it ended. */
const turn = (ran: string[]): Step => async (service, text) => {
  let aborted = false;
  try {
    await service.runActivity("turn", async (signal) => { await tick(); aborted = signal.aborted; if (!aborted) ran.push(text); });
  } finally {
    service.endTurn({ aborted, stoppedBy: "done" });
  }
};

describe("a direct activity while a started input awaits before its own", () => {
  it("is refused as busy with the input; the input runs (probe A)", async () => {
    const ran: string[] = [];
    const r = rig(turn(ran));
    expect(r.service.input("arregla el test", WEB)).toEqual({ status: "started" });
    let compacted = false;
    const compact = r.service.runActivity("compact", async () => { compacted = true; });
    await expect(compact).rejects.toBeInstanceOf(ActivityBusyError);
    await expect(compact).rejects.toMatchObject({ running: "input", requested: "compact" });
    await r.service.idle();
    expect(compacted).toBe(false);
    expect(ran).toEqual(["arregla el test"]);
    expect(r.errors).toEqual([]);
    expect(r.service.queued()).toEqual([]);
  });

  it("the input's own activities still run, one after the other (a slash command that compacts, then a turn)", async () => {
    const ran: string[] = [];
    const r = rig(async (service, text) => {
      await service.runActivity("compact", async () => { ran.push(`compact:${text}`); });
      await turn(ran)(service, text);
    });
    r.service.input("/compactar y sigue", WEB);
    await r.service.idle();
    expect(ran).toEqual(["compact:/compactar y sigue", "/compactar y sigue"]);
    expect(r.errors).toEqual([]);
  });

  it("once the input is done, a direct activity runs again", async () => {
    const r = rig(turn([]));
    r.service.input("hola", WEB);
    await r.service.idle();
    await expect(r.service.runActivity("compact", async () => "ok")).resolves.toBe("ok");
  });
});

describe("a restart while a started input awaits before its own activity", () => {
  it("another client's restart waits for the input: 'after-turn', then runs after it", async () => {
    const ran: string[] = [];
    const r = rig(turn(ran));
    r.service.input("arregla el test", WEB);
    expect(r.service.requestRestart("providers")).toBe("after-turn");
    await r.service.idle();
    await r.service.restarted();
    expect(ran).toEqual(["arregla el test"]);
    expect(r.errors).toEqual([]);
    expect(r.restarts()).toBe(1);
  });

  it("an input that runs no activity (a slash command that only prints) still lets the waiting restart run", async () => {
    const r = rig(async () => undefined);
    r.service.input("/ayuda", WEB);
    expect(r.service.requestRestart("providers")).toBe("after-turn");
    await r.service.idle();
    await r.service.restarted();
    expect(r.restarts()).toBe(1);
  });

  it("the input's own restart (a slash command that saves a setting) runs now and is awaited inside it", async () => {
    const answers: string[] = [];
    const r = rig(async (service) => {
      answers.push(service.requestRestart("settings"));
      await service.restarted();
      answers.push("restarted");
    });
    r.service.input("/ajustes pasos 50", WEB);
    await r.service.idle();
    expect(answers).toEqual(["now", "restarted"]);
    expect(r.restarts()).toBe(1);
    expect(r.errors).toEqual([]);
  });
});

describe("abort() while a started input has not reached its activity", () => {
  it("the input's activity never runs and the queue is held (probe A2)", async () => {
    const ran: string[] = [];
    let workStarted = false;
    const r = rig(async (service, text) => {
      try {
        await service.runActivity("turn", async () => { workStarted = true; ran.push(text); });
      } finally {
        service.endTurn({ aborted: false, threw: true });
      }
    });
    expect(r.service.input("borra la carpeta build", WEB)).toEqual({ status: "started" });
    expect(r.service.input("y luego despliega", WEB).status).toBe("queued");
    r.service.abort();
    await r.service.idle();
    expect(workStarted).toBe(false);
    expect(ran).toEqual([]);
    expect(r.errors).toHaveLength(1);
    expect(r.errors[0]).toBeInstanceOf(ActivityAbortedError);
    const held = r.events.filter((event) => event.type === "held-draft");
    expect(held).toEqual([{ type: "held-draft", text: "y luego despliega", reason: "unfinished" }]);
    expect(r.service.queued()).toEqual([]);
  });

  it("after its activity ended, nothing more the aborted input asks for runs", async () => {
    const ran: string[] = [];
    let releaseTurn: () => void = () => undefined;
    const r = rig(async (service, text) => {
      await service.runActivity("turn", () => new Promise<void>((resolve) => { releaseTurn = resolve; }));
      ran.push(`turn:${text}`);
      await tick(10); // the TUI's work after the turn (the /claves offer)
      await service.runActivity("compact", async () => { ran.push("compact"); });
    });
    r.service.input("hola", WEB);
    await tick(20);
    releaseTurn();
    await tick();
    r.service.abort();
    await r.service.idle();
    expect(ran).toEqual(["turn:hola"]);
    expect(r.errors[0]).toBeInstanceOf(ActivityAbortedError);
  });

  it("an abort does not reach the next input once the aborted one is done", async () => {
    const ran: string[] = [];
    const r = rig(turn(ran));
    r.service.input("primera", WEB);
    r.service.abort();
    await r.service.idle();
    r.service.input("segunda", WEB);
    await r.service.idle();
    expect(ran).toEqual(["segunda"]);
  });
});

/** Like rig, with one ordered log: the restart and the input's own steps (S3-C1-01). */
function orderedRig(step: (service: ReturnType<typeof createAgentService>, text: string, log: string[]) => Promise<void>) {
  const log: string[] = [];
  const errors: unknown[] = [];
  const service: ReturnType<typeof createAgentService> = createAgentService({
    scope: { kind: "project", pid: "p1" }, redactor: () => redactor, timeZone: "UTC",
    quotaFacts: (_q, at) => ({ model: "m", waitUntil: { at, basis: "freevibe" }, addKeySuggestions: [] }),
    drainFacts: () => ({ writes: 0, shellOnHost: true }),
    sessions: {
      root: "/tmp/p", chatOnly: false, open: async () => undefined,
      current: () => ({ id: "s1", history: [] }),
      store: () => ({ resume: async () => ({ ok: false, reason: "not-found" }), list: async () => [] }),
      restart: async () => { log.push("restart"); await tick(); },
    },
    dispatch: async (text) => {
      try {
        await step(service, text, log);
      } catch (error: unknown) {
        errors.push(error);
      }
      log.push("input-done");
    },
  });
  return { service, log, errors };
}

/** Resolves "done", or "HUNG" when `work` has not settled after `ms`. */
const within = (work: Promise<unknown>, ms = 500): Promise<string> =>
  Promise.race([work.then(() => "done"), tick(ms).then(() => "HUNG")]);

describe("another client's restart asked for during the input's own activity (S3-C1-01)", () => {
  it("compact, then a turn: the turn runs and the restart starts only after the dispatcher returns", async () => {
    const r = orderedRig(async (service, text, log) => {
      await service.runActivity("compact", async () => { log.push("compact"); await tick(10); });
      await service.runActivity("turn", async () => { log.push(`turn:${text}`); });
      service.endTurn({ aborted: false, stoppedBy: "done" });
      await tick(10); // the TUI's work after the turn (the /claves offer, the handoff)
    });
    expect(r.service.input("/compactar y sigue", WEB)).toEqual({ status: "started" });
    await tick(2);
    expect(r.service.requestRestart("providers")).toBe("after-turn");
    await r.service.idle();
    await r.service.restarted();
    expect(r.errors).toEqual([]);
    expect(r.log).toEqual(["compact", "turn:/compactar y sigue", "input-done", "restart"]);
  });

  it("the input's own restart asked for during its activity still runs when that activity ends", async () => {
    const answers: string[] = [];
    const r = orderedRig(async (service) => {
      await service.runActivity("compact", async () => { answers.push(service.requestRestart("settings")); });
      await service.restarted();
      answers.push("restarted");
    });
    r.service.input("/ajustes pasos 50", WEB);
    expect(await within(r.service.idle())).toBe("done");
    expect(answers).toEqual(["after-turn", "restarted"]);
    expect(r.log).toEqual(["restart", "input-done"]);
    expect(r.errors).toEqual([]);
  });

  it("the input's own restart runs, another client asks meanwhile, then the input awaits restarted(): no deadlock", async () => {
    const answers: string[] = [];
    const r = orderedRig(async (service) => {
      answers.push(service.requestRestart("settings"));
      await tick(3); // the restart's activity runs (5 ms); another tab saves a key meanwhile (at 1 ms)
      await service.restarted();
      answers.push("restarted");
    });
    r.service.input("/ajustes pasos 50", WEB);
    await tick(1);
    expect(r.service.activity()).toBe("restart");
    expect(r.service.requestRestart("providers")).toBe("after-turn");
    const otherClient = r.service.restarted();
    expect(await within(r.service.idle())).toBe("done");
    expect(await within(otherClient)).toBe("done");
    expect(answers).toEqual(["now", "restarted"]);
    expect(r.log).toEqual(["restart", "input-done", "restart"]);
    expect(r.errors).toEqual([]);
  });

  it("another client's restart waits, then the input asks for one itself: one restart serves both, no deadlock", async () => {
    const answers: string[] = [];
    const r = orderedRig(async (service, _text, log) => {
      await service.runActivity("compact", async () => { log.push("compact"); await tick(10); });
      answers.push(service.requestRestart("settings"));
      await service.restarted();
      answers.push("restarted");
    });
    r.service.input("/compactar y guarda", WEB);
    await tick(2);
    expect(r.service.requestRestart("providers")).toBe("after-turn");
    const otherClient = r.service.restarted();
    expect(await within(r.service.idle())).toBe("done");
    expect(await within(otherClient)).toBe("done");
    expect(answers).toEqual(["now", "restarted"]);
    expect(r.log).toEqual(["compact", "restart", "input-done"]);
    expect(r.errors).toEqual([]);
  });
});
