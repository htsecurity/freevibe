/**
 * The SSE registry's `sendTo` (S5-R2-05): a frame for one app session reaches only that session's streams
 * of one scope, and the count says whether any stream took it.
 */
import { EventEmitter } from "node:events";
import type { ServerResponse } from "node:http";
import { describe, expect, it } from "vitest";
import { createSseRegistry } from "../src/web/sse.js";

/** A response that records what was written. */
function fakeResponse(): { readonly res: ServerResponse; readonly written: string[] } {
  const written: string[] = [];
  const emitter = new EventEmitter();
  const res = Object.assign(emitter, {
    writeHead: () => res,
    flushHeaders: () => undefined,
    write: (chunk: string) => written.push(chunk) > 0,
    end: () => undefined,
  });
  return { res: res as unknown as ServerResponse, written };
}

describe("SseRegistry.sendTo (S5-R2-05)", () => {
  it("reaches the owner's streams of the scope only", () => {
    const registry = createSseRegistry({ heartbeatMs: 60_000 });
    const mine = fakeResponse();
    const mineProject = fakeResponse();
    const other = fakeResponse();
    registry.open(mine.res, "hub", "session-a", () => undefined);
    registry.open(mineProject.res, "pid1", "session-a", () => undefined);
    registry.open(other.res, "hub", "session-b", () => undefined);
    const frame = { seq: 3, at: 1, e: { type: "project-opened", pid: "p" } };
    expect(registry.sendTo("hub", "session-a", frame)).toBe(1);
    expect(mine.written.join("")).toContain("project-opened");
    expect(mineProject.written.join("")).not.toContain("project-opened");
    expect(other.written.join("")).not.toContain("project-opened");
    expect(registry.sendTo("hub", "session-c", frame)).toBe(0);
    registry.closeAll();
  });
});
