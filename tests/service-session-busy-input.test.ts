/**
 * S6-R1-03: new, resume and continue are refused `busy` while another client's input holds the activity
 * slot (it was answered `started` and awaits before its own turn), exactly like a direct activity. The
 * input's own `/nuevo` (typed, so it runs inside its dispatcher) still applies. The session tools'
 * activities (compact) follow the same slot rule.
 */
import { describe, expect, it } from "vitest";
import { createAgentService, type AgentService } from "../src/agent/service/agent-service.js";
import type { Redactor } from "../src/agent/types.js";

const redactor: Redactor = { redact: (text) => text, redactCommandOutput: (text) => text, longestSecret: 0 };
const WEB = { id: "tab-1", kind: "web" } as const;
const tick = (ms = 5): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function rig(step: (service: AgentService, text: string) => Promise<void>) {
  let opens = 0;
  const service: AgentService = createAgentService({
    scope: { kind: "project", pid: "p1" }, redactor: () => redactor, timeZone: "UTC",
    quotaFacts: (_q, at) => ({ model: "m", waitUntil: { at, basis: "freevibe" }, addKeySuggestions: [] }),
    drainFacts: () => ({ writes: 0, shellOnHost: true }),
    sessions: {
      root: "/tmp/p", chatOnly: false, open: async () => { opens += 1; },
      current: () => ({ id: "s1", history: [] }),
      store: () => ({ resume: async () => ({ ok: false, reason: "not-found" }), list: async () => [] }),
      restart: async () => undefined,
    },
    tools: { chatOnly: false, executor: () => "host", compact: async () => true, historyTokens: () => 10, contextWindow: () => 100 },
    dispatch: async (text) => {
      await tick(20);
      await step(service, text);
    },
  });
  return { service, opens: () => opens };
}

const turn = async (service: AgentService): Promise<void> => {
  try {
    await service.runActivity("turn", async () => { await tick(); });
  } finally {
    service.endTurn({ aborted: false, stoppedBy: "done" });
  }
};

describe("new, resume and continue while another client's input holds the slot (S6-R1-03)", () => {
  it("are refused busy and open nothing; the input runs in the session it was sent to", async () => {
    const r = rig(turn);
    expect(r.service.input("carrera", WEB)).toEqual({ status: "started" });
    await expect(r.service.newSession()).resolves.toEqual({ status: "refused", code: "busy" });
    await expect(r.service.resume("s0")).resolves.toEqual({ status: "refused", code: "busy" });
    await expect(r.service.continueLatest()).resolves.toEqual({ status: "refused", code: "busy" });
    await r.service.idle();
    expect(r.opens()).toBe(0);
    await expect(r.service.newSession()).resolves.toEqual({ status: "applied" });
    expect(r.opens()).toBe(1);
  });

  it("a typed /nuevo runs inside its own input and applies", async () => {
    const results: unknown[] = [];
    const r = rig(async (service) => { results.push(await service.newSession()); });
    r.service.input("/nuevo", WEB);
    await r.service.idle();
    expect(results).toEqual([{ status: "applied" }]);
  });

  it("compact from a route is refused busy too while the input awaits", async () => {
    const r = rig(turn);
    r.service.input("carrera", WEB);
    const outcome = await r.service.compact();
    expect(outcome).toEqual({ status: "refused", code: "busy" });
    await r.service.idle();
    await expect(r.service.runActivity("compact", async () => "ok")).resolves.toBe("ok");
  });
});
