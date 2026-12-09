/**
 * The service's one activity and abort (web spec §1.4: "One activity per service"; abort() "= Esc: aborts
 * the activity; turn prompts → cancel value"; S3-R1-01, S3-R1-02). A second activity while one runs is
 * refused; activity start and end reach subscribers; abort() aborts the running signal first and then
 * resolves every turn prompt to its cancel value.
 */
import { describe, expect, it } from "vitest";
import { ActivityBusyError } from "../src/agent/service/activity.js";
import { createAgentService } from "../src/agent/service/agent-service.js";
import type { SeqEvent, ServiceEvent } from "../src/agent/service/service-event.js";
import type { PermissionRequest, Redactor } from "../src/agent/types.js";

const redactor: Redactor = { redact: (text) => text, redactCommandOutput: (text) => text, longestSecret: 0 };
const ORIGIN = { provider: "kilo", model: "m" } as const;
const ls: PermissionRequest = {
  kind: "command", command: "ls", cwd: "/p", shell: "bash", timeoutSeconds: 60, requestedBy: ORIGIN,
  classification: { level: "other", compound: false, reasons: [], runsProjectCode: false, invisible: false, grantable: true, network: false, runsHiddenCommand: false, projectTask: false },
};

function service(): { readonly service: ReturnType<typeof createAgentService>; readonly frames: SeqEvent[]; readonly local: ServiceEvent[] } {
  const local: ServiceEvent[] = [];
  const created = createAgentService({
    scope: { kind: "project", pid: "p1" }, redactor: () => redactor, timeZone: "UTC",
    quotaFacts: (_question, at) => ({ model: "kilo/m", waitUntil: { at, basis: "freevibe" }, addKeySuggestions: [] }),
    local: { onServiceEvent: (event) => local.push(event) },
  });
  const frames: SeqEvent[] = [];
  created.subscribe((frame) => frames.push(frame));
  return { service: created, frames, local };
}

describe("one activity per service", () => {
  it("runs one activity; a second while it runs is refused and leaves the first running", async () => {
    const { service: agent } = service();
    let release: () => void = () => undefined;
    const first = agent.runActivity("turn", () => new Promise<string>((resolve) => { release = () => resolve("done"); }));
    expect(agent.activity()).toBe("turn");
    await expect(agent.runActivity("compact", async () => "no")).rejects.toBeInstanceOf(ActivityBusyError);
    expect(agent.activity()).toBe("turn");
    release();
    await expect(first).resolves.toBe("done");
    expect(agent.activity()).toBeUndefined();
    await expect(agent.runActivity("compact", async () => "next")).resolves.toBe("next");
  });

  it("an activity that throws still ends, and start and end reach subscribers and the local client", async () => {
    const { service: agent, frames, local } = service();
    await expect(agent.runActivity("shell", async () => { throw new Error("boom"); })).rejects.toThrow("boom");
    expect(agent.activity()).toBeUndefined();
    const activity = (events: readonly ServiceEvent[]): unknown[] => events.filter((event) => event.type === "activity");
    expect(activity(frames.map((frame) => frame.e))).toEqual([
      { type: "activity", kind: "shell", state: "start" },
      { type: "activity", kind: "shell", state: "end" },
    ]);
    expect(activity(local)).toHaveLength(2);
  });
});

describe("abort() is Esc", () => {
  it("aborts the running activity's signal before the turn prompts resolve to their cancel values", async () => {
    const { service: agent } = service();
    const order: string[] = [];
    let seen: AbortSignal | undefined;
    const running = agent.runActivity("turn", async (signal) => {
      seen = signal;
      signal.addEventListener("abort", () => order.push("signal"));
      const decision = await agent.host.askPermission(ls);
      order.push(`prompt:${decision.kind}`);
      return decision;
    });
    await Promise.resolve();
    expect(agent.pending()).toHaveLength(1);
    agent.abort();
    await expect(running).resolves.toEqual({ kind: "deny" });
    expect(seen?.aborted).toBe(true);
    expect(order).toEqual(["signal", "prompt:deny"]);
    expect(agent.pending()).toEqual([]);
  });

  it("is harmless when idle, and the next activity gets a fresh signal", async () => {
    const { service: agent } = service();
    agent.abort();
    const aborted = await agent.runActivity("turn", async (signal) => signal.aborted);
    expect(aborted).toBe(false);
  });
});
