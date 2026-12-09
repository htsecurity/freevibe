/**
 * S6-R2-01: a new, resumed or continued conversation holds the one activity while it opens, so an input
 * sent meanwhile (another tab, or Enter right after the click) waits behind the switch and runs in the
 * conversation that opened, never in the one just left. The input-first order stays refused `busy`
 * (S6-R1-03, service-session-busy-input.test.ts).
 */
import { describe, expect, it } from "vitest";
import { createAgentService, type AgentService } from "../src/agent/service/agent-service.js";
import type { ServiceEvent } from "../src/agent/service/service-event.js";
import type { LoadedSession, SessionWriter } from "../src/agent/session-store.js";
import type { Redactor } from "../src/agent/types.js";

const redactor: Redactor = { redact: (text) => text, redactCommandOutput: (text) => text, longestSecret: 0 };
const WEB = { id: "tab-1", kind: "web" } as const;
const tick = (ms = 5): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const stored = (id: string): LoadedSession => ({ id, entries: [], handoff: undefined } as unknown as LoadedSession);

function rig() {
  let live = "old";
  let opened = 0;
  const ranIn: string[] = [];
  const kinds: string[] = [];
  const service: AgentService = createAgentService({
    scope: { kind: "project", pid: "p1" }, redactor: () => redactor, timeZone: "UTC",
    quotaFacts: (_q, at) => ({ model: "m", waitUntil: { at, basis: "freevibe" }, addKeySuggestions: [] }),
    drainFacts: () => ({ writes: 0, shellOnHost: true }),
    sessions: {
      root: "/tmp/p", chatOnly: false,
      // Opening takes a while (the store, the gateway, the welcome facts): the switch is not atomic.
      open: async (_history, writer: SessionWriter | undefined) => {
        await tick(20);
        opened += 1;
        live = writer === undefined ? `new-${opened}` : "resumed";
      },
      current: () => ({ id: live, history: [] }),
      store: () => ({
        resume: async (id: string) => {
          await tick(10);
          return { ok: true, session: stored(id), writer: {} as SessionWriter };
        },
        list: async () => {
          await tick(10);
          return [{ id: "older", updatedAt: 1, firstPrompt: "uno", requests: 1 }] as never;
        },
      }),
      restart: async () => undefined,
    },
    tools: { chatOnly: false, executor: () => "host", compact: async () => true, historyTokens: () => 10, contextWindow: () => 100 },
    dispatch: async () => {
      ranIn.push(live);
      await service.runActivity("turn", async () => { await tick(); }).finally(() => service.endTurn({ aborted: false, stoppedBy: "done" }));
    },
    local: { onServiceEvent: (event: ServiceEvent) => { if (event.type === "activity" && event.state === "start") kinds.push(event.kind); } },
  });
  return { service, ranIn, kinds };
}

describe("an input sent while the conversation switches (S6-R2-01)", () => {
  it("newSession then input in the same tick: the input runs in the new conversation", async () => {
    const r = rig();
    const switched = r.service.newSession();
    expect(r.service.input("segunda", WEB)).toEqual({ status: "queued", position: 1 });
    await expect(switched).resolves.toEqual({ status: "applied" });
    await r.service.idle();
    expect(r.ranIn).toEqual(["new-1"]);
    expect(r.kinds).toEqual(["session", "turn"]);
  });

  it("resume then input: the input runs in the resumed conversation", async () => {
    const r = rig();
    const switched = r.service.resume("older");
    r.service.input("segunda", WEB);
    await expect(switched).resolves.toMatchObject({ status: "resumed", id: "older" });
    await r.service.idle();
    expect(r.ranIn).toEqual(["resumed"]);
  });

  it("continueLatest then input: the input waits for the list and the open", async () => {
    const r = rig();
    const switched = r.service.continueLatest();
    r.service.input("segunda", WEB);
    await expect(switched).resolves.toMatchObject({ status: "resumed", id: "older" });
    await r.service.idle();
    expect(r.ranIn).toEqual(["resumed"]);
  });

  it("a second switch while one runs is refused busy, and a direct activity too", async () => {
    const r = rig();
    const first = r.service.newSession();
    await expect(r.service.newSession()).resolves.toEqual({ status: "refused", code: "busy" });
    await expect(r.service.resume("older")).resolves.toEqual({ status: "refused", code: "busy" });
    await expect(r.service.compact()).resolves.toEqual({ status: "refused", code: "busy" });
    await expect(first).resolves.toEqual({ status: "applied" });
    expect(r.service.activity()).toBeUndefined();
  });

  it("a refused resume (not found) frees the slot and drains what waited", async () => {
    const r = rig();
    const missing = createAgentService({
      scope: { kind: "project", pid: "p1" }, redactor: () => redactor, timeZone: "UTC",
      quotaFacts: (_q, at) => ({ model: "m", waitUntil: { at, basis: "freevibe" }, addKeySuggestions: [] }),
      sessions: {
        root: "/tmp/p", chatOnly: false, open: async () => undefined, current: () => ({ id: "s", history: [] }),
        store: () => ({ resume: async () => { await tick(10); return { ok: false, reason: "not-found" }; }, list: async () => [] }),
        restart: async () => undefined,
      },
      dispatch: async () => { r.ranIn.push("ran"); },
    });
    const switched = missing.resume("gone");
    expect(missing.input("hola", WEB)).toMatchObject({ status: "queued" });
    await expect(switched).resolves.toEqual({ status: "refused", code: "not-found" });
    await missing.idle();
    expect(r.ranIn).toEqual(["ran"]);
  });
});
