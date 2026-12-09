/**
 * close() (S3-R2-05; web spec §1.7 shutdown "abort every activity, resolve prompts to their cancel value"):
 * the running activity is aborted, a prompt opened after close resolves at once to its cancel value and is
 * never shown to a client, and a restart asked for before close does not run when the aborted activity ends.
 * After close nothing new starts (S3-R3-03): a restart answers "closed" and does not run, runActivity rejects
 * with ServiceClosedError, and setMode, setModel, cycleMode, leaveSandbox, newSession, resume and
 * continueLatest answer refused with code "closed" without touching the session; openSession and start
 * open nothing (S3-C1-04).
 */
import { describe, expect, it } from "vitest";
import { ServiceClosedError } from "../src/agent/service/activity.js";
import { createAgentService } from "../src/agent/service/agent-service.js";
import type { PendingPrompt } from "../src/agent/service/prompt-broker.js";
import type { SeqEvent } from "../src/agent/service/service-event.js";
import type { PermissionRequest, Redactor } from "../src/agent/types.js";

const redactor: Redactor = { redact: (text) => text, redactCommandOutput: (text) => text, longestSecret: 0 };
const ls: PermissionRequest = {
  kind: "command", command: "npm test", cwd: "/p", shell: "bash", timeoutSeconds: 60, requestedBy: { provider: "kilo", model: "m" },
  classification: { level: "other", compound: false, reasons: [], runsProjectCode: false, invisible: false, grantable: true, network: false, runsHiddenCommand: false, projectTask: false },
};
const tick = (ms = 5): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function rig() {
  const shown: PendingPrompt[] = [];
  let restarts = 0;
  const service = createAgentService({
    scope: { kind: "project", pid: "p1" }, redactor: () => redactor, timeZone: "UTC",
    quotaFacts: (_question, at) => ({ model: "m", waitUntil: { at, basis: "freevibe" }, addKeySuggestions: [] }),
    local: { onPrompt: (prompt) => shown.push(prompt) },
    sessions: {
      root: "/tmp/p", chatOnly: false,
      open: async () => undefined,
      current: () => ({ id: "s1", history: [] }),
      store: () => ({ resume: async () => ({ ok: false, reason: "not-found" }), list: async () => [] }),
      restart: async () => { restarts += 1; },
    },
  });
  const frames: SeqEvent[] = [];
  service.subscribe((frame) => frames.push(frame));
  return { service, shown, frames, restarts: () => restarts };
}

describe("close() during a turn", () => {
  it("aborts the running activity, and a permission asked after close resolves at once to deny, unseen", async () => {
    const r = rig();
    let aborted = false;
    const turn = r.service.runActivity("turn", (signal) => new Promise<void>((resolve) => {
      signal.addEventListener("abort", () => { aborted = true; resolve(); });
    }));
    await r.service.close();
    expect(aborted).toBe(true);
    await turn;
    expect(r.service.activity()).toBeUndefined();
    let settled: unknown = "never";
    void r.service.host.askPermission(ls).then((decision) => { settled = decision; });
    await tick();
    expect(settled).toEqual({ kind: "deny" });
    expect(r.service.pending()).toEqual([]);
    expect(r.shown).toEqual([]);
    expect(r.frames.some((frame) => frame.e.type === "prompt-open")).toBe(false);
  });

  it("a restart asked for mid-turn does not run once close aborted the turn", async () => {
    const r = rig();
    const turn = r.service.runActivity("turn", (signal) => new Promise<void>((resolve) => { signal.addEventListener("abort", () => resolve()); }));
    expect(r.service.requestRestart("providers")).toBe("after-turn");
    await r.service.close();
    await turn;
    await tick();
    expect(r.restarts()).toBe(0);
    expect(r.service.activity()).toBeUndefined();
  });
});

describe("after close() nothing new starts (probe B)", () => {
  it("a restart, a direct activity, a mode or model switch and a new session are refused; no port runs", async () => {
    let restarts = 0;
    let opens = 0;
    let resumes = 0;
    let mode: "auto-edit" | "auto" | "ask" | "plan" | "full" = "auto-edit";
    let grantsCleared = 0;
    let modelApplied = 0;
    const service = createAgentService({
      scope: { kind: "project", pid: "p1" }, redactor: () => redactor, timeZone: "UTC",
      quotaFacts: (_q, at) => ({ model: "m", waitUntil: { at, basis: "freevibe" }, addKeySuggestions: [] }),
      sessions: {
        root: "/tmp/p", chatOnly: false,
        open: async () => { opens += 1; },
        current: () => ({ id: "s1", history: [] }),
        store: () => ({ resume: async () => { resumes += 1; return { ok: false, reason: "not-found" }; }, list: async () => [] }),
        restart: async () => { restarts += 1; },
      },
      modes: { current: () => mode, apply: (next) => { mode = next; }, executor: () => "host", chatOnly: false, clearGrants: () => { grantsCleared += 1; return 0; } },
      models: { current: () => "m", live: () => [], offers: () => [], runtime: () => { throw new Error("no runtime"); }, apply: async () => { modelApplied += 1; } },
    });
    await service.close();
    expect(service.requestRestart("providers")).toBe("closed");
    await service.restarted();
    let ranActivity = false;
    await expect(service.runActivity("compact", async () => { ranActivity = true; })).rejects.toBeInstanceOf(ServiceClosedError);
    const closed = { status: "refused", code: "closed" };
    await expect(service.setMode("auto", { id: "tab-1", kind: "web" })).resolves.toEqual(closed);
    await expect(service.setModel("x/y", { id: "tab-1", kind: "web" })).resolves.toEqual(closed);
    expect(service.cycleMode()).toEqual(closed);
    expect(service.leaveSandbox("ask")).toEqual(closed);
    await expect(service.newSession()).resolves.toEqual(closed);
    await expect(service.resume("s2")).resolves.toEqual(closed);
    await expect(service.continueLatest()).resolves.toEqual(closed);
    await tick();
    expect({ restarts, ranActivity, mode, opens, resumes, grantsCleared, modelApplied }).toEqual({
      restarts: 0, ranActivity: false, mode: "auto-edit", opens: 0, resumes: 0, grantsCleared: 0, modelApplied: 0,
    });
  });
});

describe("after close() no session opens (S3-C1-04)", () => {
  it("openSession resolves without the port; start opens no sandbox and no session and answers the resume refused 'closed'", async () => {
    let opens = 0;
    let sandboxes = 0;
    let lists = 0;
    const service = createAgentService({
      scope: { kind: "project", pid: "p1" }, redactor: () => redactor, timeZone: "UTC",
      quotaFacts: (_q, at) => ({ model: "m", waitUntil: { at, basis: "freevibe" }, addKeySuggestions: [] }),
      sessions: {
        root: "/tmp/p", chatOnly: false,
        open: async () => { opens += 1; },
        current: () => undefined,
        store: () => ({ resume: async () => ({ ok: false, reason: "not-found" }), list: async () => { lists += 1; return []; } }),
        restart: async () => undefined,
        enterSandbox: async () => { sandboxes += 1; return true; },
      },
    });
    await service.close();
    await expect(service.openSession([], undefined, true)).resolves.toBeUndefined();
    await expect(service.start({ enterSandbox: true, continueLast: true })).resolves.toEqual({
      sandbox: false, resumed: { status: "refused", code: "closed" },
    });
    expect({ opens, sandboxes, lists }).toEqual({ opens: 0, sandboxes: 0, lists: 0 });
  });
});
