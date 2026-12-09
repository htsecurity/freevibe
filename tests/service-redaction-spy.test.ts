/**
 * Every frame a subscriber receives passed redactEvent (web spec §1.4 "Redaction", S3 security item;
 * SC-13). redactEvent is wrapped in a spy (vi.mock with importOriginal, so the pipeline's own import is
 * the spy) that remembers every object it returned. A live frame's `e` must be one of those objects, for
 * every kind the service sends today: core events (text released by the hold-back, reasoning,
 * tool-start, answer, turn-end), prompt-open and prompt-closed, the quota card's open-keys action and a
 * published sandbox-progress event. A replayed frame is the stored live frame, except merged text runs
 * (EventLog coalescing), which are joined from redacted texts and are checked to be a fixed point of
 * redactEvent with no secret left. The one frame built outside the pipeline is `reset`, which carries no
 * data (decision logged 2026-12-07 web S3 part 3).
 */
import { describe, expect, it, vi } from "vitest";
import type * as Redact from "../src/agent/service/event-redact.js";
import type { ServiceEvent, SeqEvent } from "../src/agent/service/service-event.js";
import type { CommandClassification, PermissionRequest, Redactor } from "../src/agent/types.js";

const seen = vi.hoisted(() => ({ outputs: new WeakSet<object>(), calls: 0 }));

vi.mock("../src/agent/service/event-redact.js", async (importOriginal) => {
  const original = await importOriginal<typeof Redact>();
  return {
    ...original,
    redactEvent: (event: ServiceEvent, redactor: Redact.EventRedactor): ServiceEvent => {
      seen.calls += 1;
      const out = original.redactEvent(event, redactor);
      seen.outputs.add(out);
      return out;
    },
  };
});

const { createAgentService } = await import("../src/agent/service/agent-service.js");
const { redactEvent } = await import("../src/agent/service/event-redact.js");

const SECRET = "SECRETvalue1234567890";
const WEB = { id: "tab-1", kind: "web" } as const;
const ORIGIN = { provider: "kilo", model: "m" } as const;
const REDACTOR: Redactor = {
  redact: (text) => text.replaceAll(SECRET, "[redacted]"),
  redactCommandOutput: (text) => text.replaceAll(SECRET, "[redacted]"),
  longestSecret: SECRET.length,
};
const CLASSIFICATION: CommandClassification = {
  level: "other", compound: false, reasons: [], runsProjectCode: false, invisible: false, grantable: true, network: false, runsHiddenCommand: false, projectTask: false,
};
const COMMAND: PermissionRequest = { kind: "command", command: `echo ${SECRET}`, cwd: "/p", shell: "bash", timeoutSeconds: 60, requestedBy: ORIGIN, classification: CLASSIFICATION };

/** Drives one turn's worth of every frame kind the service sends today. */
async function drive(service: ReturnType<typeof createAgentService>, advance: (ms: number) => void): Promise<void> {
  const { host } = service;
  host.emit({ type: "step-start", step: 1 });
  host.emit({ type: "reasoning", chars: 30, text: `thinking about ${SECRET} ` });
  for (const piece of `the key is ${SECRET} and more text after it`.match(/.{1,4}/gu) ?? []) host.emit({ type: "text", text: piece });
  host.emit({ type: "tool-start", name: "run_command", call: { id: "c1", name: "run_command", args: JSON.stringify({ command: `echo ${SECRET}` }) } });
  const permission = host.askPermission(COMMAND);
  const quota = host.ask({ kind: "quota", attempts: [], localAvailable: false });
  await vi.waitFor(() => { expect(service.pending()).toHaveLength(2); });
  advance(1_000);
  for (const prompt of service.pending()) service.answer(prompt.id, { value: prompt.kind === "question/quota" ? "add-key" : "deny-tell", ...(prompt.kind === "question/quota" ? {} : { note: `no ${SECRET}` }) }, WEB);
  await permission;
  await quota;
  service.publish({ type: "sandbox-progress", event: { kind: "command-container", state: "started" } });
  host.emit({ type: "advisor", model: "m", reason: "r", advice: `use ${SECRET}` });
  host.emit({ type: "answer", origin: ORIGIN, privacy: "unknown" });
}

describe("every frame a subscriber receives passed redactEvent (spy)", () => {
  it("live frames are redactEvent's own outputs, for every kind the service sends", async () => {
    let now = 5_000;
    const service = createAgentService({
      scope: { kind: "project", pid: "p1" },
      redactor: () => REDACTOR,
      timeZone: "UTC",
      clock: () => now,
      quotaFacts: (_question, at) => ({ model: "kilo/m", waitUntil: { at: at + 60_000, basis: "freevibe" }, addKeySuggestions: ["groq"] }),
    });
    const frames: SeqEvent[] = [];
    service.subscribe((frame) => frames.push(frame));
    await drive(service, (ms) => { now += ms; });

    const kinds = new Set(frames.map((frame) => (frame.e.type === "agent" ? `agent:${frame.e.event.type}` : frame.e.type)));
    for (const kind of ["text", "agent:reasoning", "agent:tool-start", "prompt-open", "prompt-closed", "action", "sandbox-progress", "agent:advisor", "agent:answer"]) expect(kinds).toContain(kind);
    for (const frame of frames) expect(seen.outputs.has(frame.e), `frame ${frame.seq} (${frame.e.type}) did not come from redactEvent`).toBe(true);
    expect(JSON.stringify(frames)).not.toContain(SECRET);
    service.close();
  });

  it("replayed frames are the stored redacted frames; merged text is a redacted fixed point", async () => {
    let now = 5_000;
    const service = createAgentService({
      scope: { kind: "project", pid: "p1" },
      redactor: () => REDACTOR,
      timeZone: "UTC",
      clock: () => now,
      quotaFacts: (_question, at) => ({ model: "kilo/m", waitUntil: { at: at + 60_000, basis: "freevibe" }, addKeySuggestions: ["groq"] }),
    });
    await drive(service, (ms) => { now += ms; });
    const replayed: SeqEvent[] = [];
    service.subscribe((frame) => replayed.push(frame), 0);
    expect(replayed.length).toBeGreaterThan(0);
    for (const frame of replayed) {
      if (frame.e.type === "reset") continue;
      if (seen.outputs.has(frame.e)) continue;
      expect(frame.e.type).toBe("text");
      expect(redactEvent(frame.e, REDACTOR)).toEqual(frame.e);
    }
    expect(JSON.stringify(replayed)).not.toContain(SECRET);
    service.close();
  });
});
