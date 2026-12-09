/**
 * Leaving the sandbox goes through the service's mode rules (S3 amendment of 2026-12-07, S3-R1-01 residual;
 * web spec §1.4 "the only path to change … mode", P44): leaveSandbox(hostMode) retargets the open set-mode
 * consents to the host mode, clears the session's command grants whenever the host mode is Manual (Full in
 * the sandbox drops to Manual on the host; Manual stays Manual, S3-C1-03) and says so, and sends a status frame. It does not announce Auto
 * itself: the caller announces once after reopening the session on the host.
 */
import { describe, expect, it } from "vitest";
import { createAgentService } from "../src/agent/service/agent-service.js";
import { GRANTS_CLEARED_NOTICE } from "../src/agent/service/copy.js";
import type { SeqEvent, ServiceEvent } from "../src/agent/service/service-event.js";
import type { StatusSnapshot } from "../src/agent/service/status.js";
import type { PermissionMode, Redactor } from "../src/agent/types.js";

const redactor: Redactor = { redact: (text) => text, redactCommandOutput: (text) => text, longestSecret: 0 };
const WEB = { id: "tab-1", kind: "web" } as const;
const SNAPSHOT = { marker: "status" } as unknown as StatusSnapshot;

function rig(start: PermissionMode, grants: readonly string[]) {
  let mode: PermissionMode | undefined = start;
  let held = [...grants];
  const local: ServiceEvent[] = [];
  const frames: SeqEvent[] = [];
  const service = createAgentService({
    scope: { kind: "project", pid: "p1" }, redactor: () => redactor, timeZone: "UTC",
    quotaFacts: (_question, at) => ({ model: "kilo/m", waitUntil: { at, basis: "freevibe" }, addKeySuggestions: [] }),
    local: { onServiceEvent: (event) => local.push(event) },
    // The sandbox has just closed: the session's executor is the host again.
    modes: {
      current: () => mode, apply: (next) => { mode = next; }, executor: () => "host", chatOnly: false,
      clearGrants: () => { const cleared = held.length; held = []; return cleared; },
    },
    snapshot: () => SNAPSHOT,
  });
  service.subscribe((frame) => frames.push(frame));
  const notices = (kind: string): unknown[] => local.filter((event) => event.type === "notice" && event.notice.kind === kind);
  return { service, local, frames, mode: () => mode, grants: () => held, notices, close: () => { mode = undefined; } };
}

describe("leaving the sandbox through the mode rules", () => {
  it("Full in the sandbox → Manual on the host: grants cleared with the notice, then a status frame", () => {
    const r = rig("full", ["npm test", "make"]);
    expect(r.service.leaveSandbox("ask")).toEqual({ status: "applied" });
    expect(r.mode()).toBe("ask");
    expect(r.grants()).toEqual([]);
    expect(r.notices("grants-cleared")).toEqual([{ type: "notice", notice: { kind: "grants-cleared", text: GRANTS_CLEARED_NOTICE } }]);
    const types = r.frames.map((frame) => frame.e.type);
    expect(types.at(-1)).toBe("status");
  });

  it("a Full consent left open is cancelled: Full never applies after leaving the sandbox", async () => {
    const r = rig("auto-edit", []);
    const asked = await r.service.setMode("full", WEB);
    expect(asked.status).toBe("awaiting-consent");
    expect(r.service.pending()).toHaveLength(1);
    r.service.leaveSandbox("auto-edit");
    expect(r.service.pending()).toEqual([]);
    expect(r.local.some((event) => event.type === "prompt-closed" && event.by === "cancel")).toBe(true);
    if (asked.status === "awaiting-consent") expect(r.service.answer(asked.promptId, "yes", WEB).ok).toBe(false);
    expect(r.mode()).toBe("auto-edit");
  });

  it("a mode that is not Manual keeps the grants", () => {
    const auto = rig("auto", ["npm test"]);
    auto.service.leaveSandbox("auto");
    expect(auto.grants()).toEqual(["npm test"]);
  });

  it("S3-C1-03 / S3-C2-01: Manual in the sandbox and Manual on the host still clears the grants given inside it, and says so", () => {
    // A grant given in the sandbox covered a contained run; on the host the same command reaches the computer.
    const manual = rig("ask", ["npm test"]);
    expect(manual.service.leaveSandbox("ask")).toEqual({ status: "applied" });
    expect(manual.grants()).toEqual([]);
    expect(manual.notices("grants-cleared")).toEqual([{ type: "notice", notice: { kind: "grants-cleared", text: GRANTS_CLEARED_NOTICE } }]);
  });

  it("leaving into Manual with no grants says nothing", () => {
    const manual = rig("ask", []);
    manual.service.leaveSandbox("ask");
    expect(manual.notices("grants-cleared")).toEqual([]);
  });

  it("does not announce Auto itself (the caller announces once after the reopen), even from the sandbox's auto-edit to a saved Auto", () => {
    const r = rig("auto-edit", []);
    r.service.leaveSandbox("auto");
    expect(r.mode()).toBe("auto");
    expect(r.notices("auto-host")).toEqual([]);
    r.service.announceMode();
    expect(r.notices("auto-host")).toHaveLength(1);
  });

  it("without a session it is refused", () => {
    const r = rig("ask", []);
    r.close();
    expect(r.service.leaveSandbox("ask")).toEqual({ status: "refused", code: "no-session" });
  });
});
