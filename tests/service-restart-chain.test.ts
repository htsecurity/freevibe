/**
 * A restart asked for in the instant after a restart's activity ended (S3-C1-02; web spec §1.7 restart
 * fan-out): the previous restart is still settling, but the activity is free, so the new one is never
 * left pending with nothing to start it. Two ways in: an input queued behind the restart starts in that
 * instant and asks for one synchronously (then awaits restarted()), and a client retries from the failed
 * restart's own `info` event.
 */
import { describe, expect, it } from "vitest";
import { createAgentService } from "../src/agent/service/agent-service.js";
import type { ServiceEvent } from "../src/agent/service/service-event.js";
import type { Redactor } from "../src/agent/types.js";

const redactor: Redactor = { redact: (text) => text, redactCommandOutput: (text) => text, longestSecret: 0 };
const WEB = { id: "tab-1", kind: "web" } as const;
const tick = (ms = 5): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Resolves "done", or "HUNG" when `work` has not settled after `ms`. */
const within = (work: Promise<unknown>, ms = 500): Promise<string> =>
  Promise.race([work.then(() => "done", (error: unknown) => (error instanceof Error ? error.name : String(error))), tick(ms).then(() => "HUNG")]);

type Service = ReturnType<typeof createAgentService>;

function rig(options: {
  readonly dispatch?: (service: Service) => Promise<void>;
  readonly restart?: () => Promise<void>;
  readonly onEvent?: (service: Service, event: ServiceEvent) => void;
}) {
  let restarts = 0;
  const service: Service = createAgentService({
    scope: { kind: "project", pid: "p1" }, redactor: () => redactor, timeZone: "UTC",
    quotaFacts: (_q, at) => ({ model: "m", waitUntil: { at, basis: "freevibe" }, addKeySuggestions: [] }),
    drainFacts: () => ({ writes: 0, shellOnHost: true }),
    local: { onServiceEvent: (event) => options.onEvent?.(service, event) },
    sessions: {
      root: "/tmp/p", chatOnly: false, open: async () => undefined,
      current: () => ({ id: "s1", history: [] }),
      store: () => ({ resume: async () => ({ ok: false, reason: "not-found" }), list: async () => [] }),
      restart: async () => { restarts += 1; await (options.restart ?? (() => tick(10)))(); },
    },
    dispatch: async () => { await options.dispatch?.(service); },
  });
  return { service, restarts: () => restarts };
}

describe("an input queued behind a restart asks for another one as it starts", () => {
  /** Like /ajustes: ask for a restart, then wait for it. */
  const settingsInput = (answers: string[], first?: () => Promise<void>) => async (service: Service): Promise<void> => {
    await first?.();
    answers.push(service.requestRestart("settings"));
    await service.restarted();
    answers.push("restarted");
  };

  it("synchronously: idle() resolves and the restart runs twice", async () => {
    const answers: string[] = [];
    const r = rig({ dispatch: settingsInput(answers) });
    expect(r.service.requestRestart("providers")).toBe("now");
    expect(r.service.input("/ajustes pasos 50", WEB).status).toBe("queued");
    expect(await within(r.service.idle())).toBe("done");
    expect(answers).toEqual(["now", "restarted"]);
    expect(r.restarts()).toBe(2);
  });

  it("after one resolved await: idle() resolves and the restart runs twice", async () => {
    const answers: string[] = [];
    const r = rig({ dispatch: settingsInput(answers, () => Promise.resolve()) });
    r.service.requestRestart("providers");
    r.service.input("/ajustes pasos 50", WEB);
    expect(await within(r.service.idle())).toBe("done");
    expect(answers).toEqual(["now", "restarted"]);
    expect(r.restarts()).toBe(2);
  });
});

describe("a retry asked for from the failed restart's own info event", () => {
  it("runs, and restarted() reports the retry's outcome", async () => {
    let fails = 1;
    let retried: string | undefined;
    const r = rig({
      restart: async () => { await tick(); if (fails-- > 0) throw new Error("first fails"); },
      onEvent: (service, event) => { if (event.type === "info" && retried === undefined) retried = service.requestRestart("settings"); },
    });
    r.service.requestRestart("providers");
    await tick(30);
    expect(await within(r.service.restarted())).toBe("done");
    expect(retried).toBe("now");
    expect(r.restarts()).toBe(2);
  });
});
