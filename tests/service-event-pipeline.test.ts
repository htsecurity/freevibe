import { describe, expect, it } from "vitest";
import { createEventPipeline, EventLog, type SeqEvent } from "../src/agent/service/event-pipeline.js";
import { createTextHoldBack, MIN_HOLD_BACK, RELEASE_STEP_CHARS } from "../src/agent/service/text-hold-back.js";
import type { AgentEvent, Redactor } from "../src/agent/types.js";

const SECRET = "TOPSECRET-123456";
const redactor = (longestSecret = SECRET.length): Redactor => ({
  redact: (text) => text.replaceAll(SECRET, "[redacted]"),
  redactCommandOutput: (text) => text.replaceAll(SECRET, "[redacted]"),
  longestSecret,
});

const summary = { requests: 1, byProvider: {}, filesChanged: [], commandsRun: 0, ms: 1 };
const describeFrame = (frame: SeqEvent): string => (frame.e.type === "text" ? `text:${frame.e.text.length}` : frame.e.type === "agent" ? frame.e.event.type : frame.e.type);

describe("TextHoldBack", () => {
  // Non-key characters: a key-character run that crosses the release point is held whole (S2-R3-05).
  it("holds the last max(100, longestSecret) characters until the step ends", () => {
    const holdBack = createTextHoldBack(redactor());
    expect(holdBack.push(".".repeat(MIN_HOLD_BACK))).toBe("");
    expect(holdBack.push(",".repeat(RELEASE_STEP_CHARS))).toBe(".".repeat(RELEASE_STEP_CHARS));
    expect(holdBack.flush()).toBe(`${".".repeat(MIN_HOLD_BACK - RELEASE_STEP_CHARS)}${",".repeat(RELEASE_STEP_CHARS)}`);
    expect(holdBack.flush()).toBe("");
  });

  it("uses a longer hold for a longer secret, read once per step", () => {
    let reads = 0;
    const base = redactor(300);
    const holdBack = createTextHoldBack({ redact: base.redact, get longestSecret() { reads += 1; return 300; } });
    expect(holdBack.push("~".repeat(299))).toBe("");
    expect(holdBack.push("~".repeat(RELEASE_STEP_CHARS))).toBe("~".repeat(RELEASE_STEP_CHARS - 1));
    expect(reads).toBe(1);
    holdBack.flush();
    holdBack.push("d");
    expect(reads).toBe(2);
  });

  it("never ends a released piece inside a surrogate pair", () => {
    const holdBack = createTextHoldBack(redactor());
    // 99 "a", then emoji: the cut at length - 100 would land between the two halves of 🦫.
    const text = `${"a".repeat(RELEASE_STEP_CHARS)}🦫${"z".repeat(MIN_HOLD_BACK - 1)}`;
    const released = holdBack.push(text);
    expect(released).toBe("a".repeat(RELEASE_STEP_CHARS));
    expect(released + holdBack.flush()).toBe(text);
  });

  it("strips terminal sequences split across deltas", () => {
    const holdBack = createTextHoldBack(redactor());
    const out = ["hi \x1b", "[3", "1mred\x1b]0;ti", "tle\x07 done"].map((delta) => holdBack.push(delta)).join("") + holdBack.flush();
    expect(out).toBe("hi red done");
  });
});

describe("createEventPipeline", () => {
  function setup(): { pipeline: ReturnType<typeof createEventPipeline>; log: EventLog; reads: () => number } {
    let reads = 0;
    const log = new EventLog();
    const pipeline = createEventPipeline({ redactor: () => { reads += 1; return redactor(); }, log, clock: () => 42, session: () => "s1" });
    return { pipeline, log, reads: () => reads };
  }

  it("releases a step's held text before the event that ends the step, in seq order", () => {
    const { pipeline } = setup();
    const frames = [
      ...pipeline.agent({ type: "step-start", step: 1 }),
      ...pipeline.agent({ type: "text", text: "hola " }),
      ...pipeline.agent({ type: "text", text: `${SECRET} adiós` }),
      ...pipeline.agent({ type: "tool-start", call: { id: "c", name: "read_file", args: "{}" }, name: "read_file" }),
    ];
    expect(frames.map(describeFrame)).toEqual(["step-start", "text:21", "tool-start"]);
    expect(frames.map((frame) => frame.seq)).toEqual([1, 2, 3]);
    expect(frames[1]?.e).toEqual({ type: "text", text: "hola [redacted] adiós" });
    expect(frames[1]).toMatchObject({ at: 42, session: "s1" });
  });

  it.each<AgentEvent>([
    { type: "answer", origin: { provider: "p", model: "m" }, privacy: "yes" },
    { type: "turn-end", summary },
    { type: "error", error: { kind: "stall" } },
  ])("$type ends the step", (event) => {
    const { pipeline } = setup();
    pipeline.agent({ type: "text", text: "x" });
    expect(pipeline.agent(event).map(describeFrame)).toEqual(["text:1", event.type]);
  });

  it("does not end the step on other events, and flush() releases the rest", () => {
    const { pipeline } = setup();
    pipeline.agent({ type: "text", text: "x" });
    expect(pipeline.agent({ type: "reasoning", chars: 1 }).map(describeFrame)).toEqual(["reasoning"]);
    expect(pipeline.flush().map(describeFrame)).toEqual(["text:1"]);
    expect(pipeline.flush()).toEqual([]);
  });

  it("redacts service events and stores every frame in the log, text merged", () => {
    const { pipeline, log, reads } = setup();
    const frame = pipeline.service({ type: "user-message", text: `mi clave ${SECRET}` });
    expect(frame.e).toEqual({ type: "user-message", text: "mi clave [redacted]" });
    pipeline.agent({ type: "text", text: "a".repeat(300) });
    pipeline.agent({ type: "turn-end", summary });
    const stored = log.replay(0);
    expect(stored.kind === "frames" ? stored.frames.map(describeFrame) : []).toEqual(["user-message", "text:300", "turn-end"]);
    expect(reads()).toBeGreaterThanOrEqual(3);
  });

  it("builds each step's hold-back from the current redactor (a key added by a restart is held back too)", () => {
    const NEW_KEY = "NEWKEY-abcdefghijklmnop-0123456789-ABCDEFGHIJKLMNOPQRSTUVWXYZ-0123456789-abcdefghijklmnopqrstuvwxyz-0123456789";
    let current: Redactor = redactor();
    const pipeline = createEventPipeline({ redactor: () => current, log: new EventLog(), clock: () => 0 });
    pipeline.agent({ type: "text", text: "first step" });
    pipeline.agent({ type: "tool-start", call: { id: "c", name: "read_file", args: "{}" }, name: "read_file" });
    current = { redact: (text) => text.replaceAll(NEW_KEY, "[redacted]"), redactCommandOutput: (text) => text.replaceAll(NEW_KEY, "[redacted]"), longestSecret: NEW_KEY.length };
    const text = `${"filler ".repeat(20)}${NEW_KEY} end ${"tail ".repeat(20)}`;
    const frames = [...text.match(/.{1,7}/gsu) ?? []].flatMap((delta) => pipeline.agent({ type: "text", text: delta }));
    const all = [...frames, ...pipeline.flush()].map((frame) => (frame.e.type === "text" ? frame.e.text : "")).join("");
    expect(all).not.toContain("NEWKEY");
    expect(all).toContain("[redacted] end");
  });
});

