/**
 * A gateway restart that fails (S3-R3-02; web spec §1.7 restart fan-out, D21): every client gets one
 * `info` error (es/en, the reason redacted and on one line) and a `status` frame; restarted() rejects with
 * RestartFailedError on the 'now' and the 'after-turn' path; a 'now' restart nobody awaits is never an
 * unhandled rejection.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createAgentService } from "../src/agent/service/agent-service.js";
import { RESTART_FAILED_COPY } from "../src/agent/service/copy.js";
import { RestartFailedError } from "../src/agent/service/session-lifecycle.js";
import type { SeqEvent, ServiceEvent } from "../src/agent/service/service-event.js";
import type { StatusSnapshot } from "../src/agent/service/status.js";
import type { Redactor } from "../src/agent/types.js";

const SECRET = "sk-live-0123456789abcdef";
const redactor: Redactor = { redact: (text) => text.replaceAll(SECRET, "[redacted]"), redactCommandOutput: (text) => text, longestSecret: SECRET.length };
const tick = (ms = 5): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

let unhandled: unknown[] = [];
const onUnhandled = (reason: unknown): void => { unhandled = [...unhandled, reason]; };
beforeEach(() => { unhandled = []; process.on("unhandledRejection", onUnhandled); });
afterEach(() => { process.off("unhandledRejection", onUnhandled); });

function rig(restart: () => Promise<void>) {
  const local: ServiceEvent[] = [];
  const frames: SeqEvent[] = [];
  const service = createAgentService({
    scope: { kind: "project", pid: "p1" }, redactor: () => redactor, timeZone: "UTC",
    quotaFacts: (_q, at) => ({ model: "m", waitUntil: { at, basis: "freevibe" }, addKeySuggestions: [] }),
    local: { onServiceEvent: (event) => local.push(event) },
    snapshot: () => ({ mode: "ask" } as unknown as StatusSnapshot),
    sessions: {
      root: "/tmp/p", chatOnly: false, open: async () => undefined,
      current: () => ({ id: "s1", history: [] }),
      store: () => ({ resume: async () => ({ ok: false, reason: "not-found" }), list: async () => [] }),
      restart,
    },
  });
  service.subscribe((frame) => frames.push(frame));
  return { service, local, frames };
}

const failing = async (): Promise<void> => { throw new Error(`EADDRINUSE 127.0.0.1:4141\nkey ${SECRET}`); };
const expectedText = {
  en: RESTART_FAILED_COPY.en.replace("{r}", "EADDRINUSE 127.0.0.1:4141 key [redacted]"),
  es: RESTART_FAILED_COPY.es.replace("{r}", "EADDRINUSE 127.0.0.1:4141 key [redacted]"),
};

describe("a failed restart asked for now", () => {
  it("nobody awaits restarted(): no unhandled rejection; one redacted es/en error and a status frame (probe C)", async () => {
    const r = rig(failing);
    expect(r.service.requestRestart("providers")).toBe("now");
    await tick(30);
    expect(unhandled).toEqual([]);
    const infos = r.local.filter((event) => event.type === "info");
    expect(infos).toEqual([{ type: "info", tone: "error", text: expectedText }]);
    const types = r.frames.map((frame) => frame.e.type);
    expect(types).toContain("info");
    expect(types.lastIndexOf("status")).toBeGreaterThan(types.indexOf("info"));
    expect(JSON.stringify(r.frames)).not.toContain(SECRET);
    expect(r.service.activity()).toBeUndefined();
  });

  it("the caller that awaits restarted() gets RestartFailedError with the cause", async () => {
    const r = rig(failing);
    r.service.requestRestart("settings");
    const outcome = await r.service.restarted().then(() => "resolved", (error: unknown) => error);
    expect(outcome).toBeInstanceOf(RestartFailedError);
    expect((outcome as RestartFailedError).cause).toBeInstanceOf(Error);
    await tick();
    expect(unhandled).toEqual([]);
  });
});

describe("a failed restart after the turn", () => {
  it("restarted() rejects and the clients are told (probe C2)", async () => {
    const r = rig(failing);
    let release: () => void = () => undefined;
    const turn = r.service.runActivity("turn", () => new Promise<void>((resolve) => { release = resolve; }));
    expect(r.service.requestRestart("providers")).toBe("after-turn");
    const outcome = r.service.restarted().then(() => "resolved", (error: unknown) => error);
    release();
    await turn;
    expect(await outcome).toBeInstanceOf(RestartFailedError);
    await tick();
    expect(unhandled).toEqual([]);
    expect(r.local.filter((event) => event.type === "info")).toEqual([{ type: "info", tone: "error", text: expectedText }]);
    expect(r.local.some((event) => event.type === "status")).toBe(true);
  });

  it("restarted() asked for after the failed restart ended still reports it", async () => {
    const r = rig(failing);
    expect(r.service.requestRestart("providers")).toBe("now");
    await tick(30);
    await expect(r.service.restarted()).rejects.toBeInstanceOf(RestartFailedError);
  });

  it("a restart that works after one that failed resolves restarted() again", async () => {
    let fail = true;
    const r = rig(async () => { if (fail) throw new Error("boom"); });
    r.service.requestRestart("providers");
    await r.service.restarted().catch(() => undefined);
    fail = false;
    r.service.requestRestart("providers");
    await expect(r.service.restarted()).resolves.toBeUndefined();
  });
});
