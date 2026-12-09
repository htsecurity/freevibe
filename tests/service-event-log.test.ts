import { describe, expect, it } from "vitest";
import { EVENT_LOG_MAX_BYTES, EVENT_LOG_MAX_FRAMES, EVENT_LOG_MAX_PINNED_BYTES, EventLog, type Replay } from "../src/agent/service/event-log.js";
import type { SeqEvent, ServiceEvent } from "../src/agent/service/service-event.js";
import type { StatusSnapshot } from "../src/agent/service/status.js";
import { seededRandom as rng } from "./helpers/seeded-random.js";

const status = (turnRequests: number): ServiceEvent => ({ type: "status", status: { model: "m", turnRequests, meters: [], mode: "ask", chatOnly: false, running: true } satisfies StatusSnapshot });
const text = (value: string): ServiceEvent => ({ type: "text", text: value });
const step = (n: number): ServiceEvent => ({ type: "agent", event: { type: "step-start", step: n } });
const turnStart: ServiceEvent = { type: "activity", kind: "turn", state: "start" };
const turnEnd: ServiceEvent = { type: "agent", event: { type: "turn-end", summary: { requests: 1, byProvider: {}, filesChanged: [], commandsRun: 0, ms: 1 } } };

function appendAll(log: EventLog, events: readonly ServiceEvent[]): SeqEvent[] {
  return events.map((e, index) => log.append(e, { at: 1_000 + index, session: "s1" }));
}

const framesOf = (replay: Replay): readonly SeqEvent[] => (replay.kind === "frames" ? replay.frames : []);

/** What a client rebuilds from frames: the text, the last status, and every other event in order. */
function reduce(frames: readonly SeqEvent[]): { text: string; status?: number; others: string[] } {
  return frames.reduce<{ text: string; status?: number; others: string[] }>((acc, frame) => {
    if (frame.e.type === "text") return { ...acc, text: acc.text + frame.e.text };
    if (frame.e.type === "status") return { ...acc, status: frame.e.status.turnRequests };
    return { ...acc, others: [...acc.others, JSON.stringify(frame.e)] };
  }, { text: "", others: [] });
}

describe("EventLog numbering and coalescing (web spec §1.2 event-pipeline, §2.8)", () => {
  it("numbers frames from 1 and replays what came after a seq", () => {
    const log = new EventLog();
    const live = appendAll(log, [step(1), step(2), step(3)]);
    expect(live.map((frame) => frame.seq)).toEqual([1, 2, 3]);
    expect(live[0]).toEqual({ seq: 1, at: 1_000, session: "s1", e: step(1) });
    expect(log.lastSeq()).toBe(3);
    expect(framesOf(log.replay(1)).map((frame) => frame.seq)).toEqual([2, 3]);
    expect(log.replay(3)).toEqual({ kind: "frames", frames: [] });
    expect(framesOf(log.replay(0)).map((frame) => frame.seq)).toEqual([1, 2, 3]);
  });

  it("merges adjacent text deltas into one stored frame with the last seq", () => {
    const log = new EventLog();
    appendAll(log, [step(1), text("Hel"), text("lo "), text("world"), step(2), text("!")]);
    const stored = framesOf(log.replay(0));
    expect(stored.map((frame) => [frame.seq, frame.e.type === "text" ? frame.e.text : frame.e.type])).toEqual([[1, "agent"], [4, "Hello world"], [5, "agent"], [6, "!"]]);
    expect(log.stats().frames).toBe(4);
  });

  it("keeps only the last of consecutive status frames", () => {
    const log = new EventLog();
    appendAll(log, [status(1), status(2), status(3), step(1), status(4)]);
    expect(framesOf(log.replay(0)).map((frame) => (frame.e.type === "status" ? frame.e.status.turnRequests : frame.e.type))).toEqual([3, "agent", 4]);
    expect(framesOf(log.replay(1)).map((frame) => frame.seq)).toEqual([3, 4, 5]);
  });

  it("answers reset for a seq inside merged text (never a duplicate), from the future, or evicted", () => {
    const log = new EventLog({ maxFrames: 3 });
    appendAll(log, [step(1), text("a"), text("b"), text("c")]);
    expect(log.replay(2)).toEqual({ kind: "reset" });
    expect(log.replay(3)).toEqual({ kind: "reset" });
    expect(framesOf(log.replay(1)).map((frame) => frame.seq)).toEqual([4]);
    expect(log.replay(99)).toEqual({ kind: "reset" });
    appendAll(log, [step(2), step(3), step(4)]);
    expect(log.replay(1)).toEqual({ kind: "reset" });
    expect(framesOf(log.replay(5)).map((frame) => frame.seq)).toEqual([6, 7]);
  });

  it("does not merge text across sessions", () => {
    const log = new EventLog();
    log.append(text("a"), { at: 1, session: "s1" });
    log.append(text("b"), { at: 2, session: "s2" });
    expect(framesOf(log.replay(0)).map((frame) => frame.session)).toEqual(["s1", "s2"]);
  });

  it("replays exactly what a live client missed, or reset, for every seq a client could hold (random runs)", () => {
    for (let seed = 1; seed <= 60; seed += 1) {
      const random = rng(seed);
      const log = new EventLog({ maxFrames: 40 + Math.floor(random() * 40), maxBytes: 4_000 + Math.floor(random() * 4_000), maxPinnedBytes: 3_000 });
      const live: SeqEvent[] = [];
      let steps = 0;
      for (let i = 0; i < 300; i += 1) {
        const roll = random();
        const event = roll < 0.45 ? text("x".repeat(1 + Math.floor(random() * 30)))
          : roll < 0.65 ? status(i)
          : roll < 0.9 ? step((steps += 1))
          : roll < 0.95 ? turnStart : turnEnd;
        live.push(log.append(event, { at: i, session: "s" }));
      }
      for (let after = 0; after <= log.lastSeq(); after += 1) {
        const replay = log.replay(after);
        const missed = live.filter((frame) => frame.seq > after);
        if (replay.kind === "reset") {
          expect(after, `seed ${seed}: the newest seq must replay`).not.toBe(log.lastSeq());
          continue;
        }
        expect(reduce(replay.frames), `seed ${seed} after ${after}`).toEqual(reduce(missed));
        expect(replay.frames.every((frame) => frame.seq > after)).toBe(true);
      }
    }
  });
});

describe("EventLog caps and pinning", () => {
  it("keeps at most 5,000 frames", () => {
    const log = new EventLog();
    appendAll(log, Array.from({ length: EVENT_LOG_MAX_FRAMES + 1_000 }, (_, n) => step(n)));
    expect(log.stats().frames).toBe(EVENT_LOG_MAX_FRAMES);
    expect(log.replay(0)).toEqual({ kind: "reset" });
    expect(framesOf(log.replay(log.lastSeq() - 10))).toHaveLength(10);
    expect(framesOf(log.replay(1_000))).toHaveLength(EVENT_LOG_MAX_FRAMES);
  });

  it("keeps at most 4 MB", () => {
    const log = new EventLog();
    const big = "y".repeat(100_000);
    appendAll(log, Array.from({ length: 60 }, (_, n) => [step(n), text(big)]).flat());
    expect(log.stats().bytes).toBeLessThanOrEqual(EVENT_LOG_MAX_BYTES);
    expect(log.stats().bytes).toBeGreaterThan(EVENT_LOG_MAX_BYTES - 300_000);
    const kept = framesOf(log.replay(log.lastSeq() - 4));
    expect(kept.map((frame) => frame.e.type)).toEqual(["agent", "text", "agent", "text"]);
  });

  it("pins the running turn past the frame and byte caps, then lets it go at turn-end", () => {
    const log = new EventLog({ maxFrames: 10, maxBytes: 100_000 });
    appendAll(log, [step(0), step(0)]);
    const start = log.append(turnStart, { at: 1 });
    appendAll(log, Array.from({ length: 50 }, (_, n) => step(n)));
    expect(log.turnStartSeq()).toBe(start.seq);
    expect(log.stats().frames).toBe(51);
    expect(framesOf(log.replay(start.seq - 1))).toHaveLength(51);
    log.append(turnEnd, { at: 2 });
    expect(log.turnStartSeq()).toBeUndefined();
    expect(log.stats().pinnedFrames).toBe(0);
    expect(log.stats().frames).toBe(10);
  });

  it("drops the oldest pinned frames past 16 MB, and a replay from before them resets", () => {
    const log = new EventLog();
    const start = log.append(turnStart, { at: 0 });
    const mb = "z".repeat(1024 * 1024);
    appendAll(log, Array.from({ length: 20 }, (_, n) => [step(n), text(mb)]).flat());
    expect(log.stats().pinnedBytes).toBeLessThanOrEqual(EVENT_LOG_MAX_PINNED_BYTES);
    expect(log.stats().pinnedBytes).toBeGreaterThan(EVENT_LOG_MAX_PINNED_BYTES - 2 * 1024 * 1024);
    expect(log.replay(start.seq - 1)).toEqual({ kind: "reset" });
    expect(framesOf(log.replay(log.lastSeq() - 2))).toHaveLength(2);
  });
});
