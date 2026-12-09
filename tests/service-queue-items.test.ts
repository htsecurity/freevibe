/**
 * Web S5 (§2.4 `GET /queue`, `DELETE /queue/:itemId`, §2.8 reconnect): each queued item carries an opaque
 * random id in the `queue` frame and in `queuedItems()`; removing one by id drops exactly that item (and who
 * sent it), and the service reports where its event stream is (`stream()`: lastSeq and the running turn's
 * first seq), so `/state` can tell a reconnecting tab where to replay from.
 */
import { describe, expect, it } from "vitest";
import { createAgentService } from "../src/agent/service/agent-service.js";
import type { SeqEvent } from "../src/agent/service/service-event.js";
import type { Redactor } from "../src/agent/types.js";

const redactor: Redactor = { redact: (text) => text, redactCommandOutput: (text) => text, longestSecret: 0 };
const WEB = { id: "tab-1", kind: "web" } as const;

function rig() {
  const ran: string[] = [];
  let release: () => void = () => undefined;
  const service = createAgentService({
    scope: { kind: "project", pid: "p1" }, redactor: () => redactor, timeZone: "UTC",
    quotaFacts: (_question, at) => ({ model: "m", waitUntil: { at, basis: "freevibe" }, addKeySuggestions: [] }),
    dispatch: async (text) => {
      ran.push(text);
      if (text === "first") await new Promise<void>((resolve) => { release = resolve; });
    },
  });
  const frames: SeqEvent[] = [];
  service.subscribe((frame) => frames.push(frame));
  return { service, ran, frames, release: () => release() };
}

describe("queued items", () => {
  it("carry ids in queuedItems() and in the queue frame, and remove(id) drops exactly that one", async () => {
    const { service, ran, frames, release } = rig();
    service.input("first", WEB);
    service.input("second", WEB);
    service.input("third", WEB);
    const items = service.queuedItems();
    expect(items.map((item) => item.text)).toEqual(["second", "third"]);
    for (const item of items) expect(item.id).toMatch(/^[A-Za-z0-9_-]{22}$/u);
    expect(new Set(items.map((item) => item.id)).size).toBe(2);
    const queueFrame = frames.filter((frame) => frame.e.type === "queue").at(-1);
    expect(queueFrame?.e).toEqual({ type: "queue", items });

    expect(service.removeQueued(items[0]?.id ?? "")).toBe(true);
    expect(service.removeQueued("nope")).toBe(false);
    expect(service.queuedItems().map((item) => item.text)).toEqual(["third"]);
    release();
    await service.idle();
    expect(ran).toEqual(["first", "third"]);
  });
});

describe("stream position", () => {
  it("reports lastSeq and the running turn's first seq", async () => {
    const service = createAgentService({ scope: { kind: "project", pid: "p1" }, redactor: () => redactor, timeZone: "UTC", quotaFacts: (_q, at) => ({ model: "m", waitUntil: { at, basis: "freevibe" }, addKeySuggestions: [] }) });
    expect(service.stream()).toEqual({ lastSeq: 0 });
    let inside: ReturnType<typeof service.stream> | undefined;
    await service.runActivity("turn", async () => {
      service.publish({ type: "info", tone: "ok", text: { es: "a", en: "a" } });
      inside = service.stream();
    });
    expect(inside?.turnStartSeq).toBe(1);
    expect(inside?.lastSeq).toBe(2);
    expect(service.stream().turnStartSeq).toBeUndefined();
  });
});
