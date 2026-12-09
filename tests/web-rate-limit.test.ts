/** SC-22 limiters on a fake clock: a token bucket per key and a sliding window counter per key. */
import { describe, expect, it } from "vitest";
import { createTokenBucket, createWindowCounter } from "../src/web/rate-limit.js";

function fakeClock(): { now: () => number; advance: (ms: number) => void } {
  let at = 1_000_000;
  return { now: () => at, advance: (ms) => { at += ms; } };
}

describe("token bucket", () => {
  it("allows the burst, then the rate, per key", () => {
    const clock = fakeClock();
    const bucket = createTokenBucket({ ratePerSecond: 30, burst: 90 }, clock.now);
    const taken = Array.from({ length: 100 }, () => bucket.take("a")).filter(Boolean).length;
    expect(taken).toBe(90);
    expect(bucket.take("b")).toBe(true);
    clock.advance(1_000);
    const refilled = Array.from({ length: 40 }, () => bucket.take("a")).filter(Boolean).length;
    expect(refilled).toBe(30);
  });

  it("forgets idle keys so the map stays bounded", () => {
    const clock = fakeClock();
    const bucket = createTokenBucket({ ratePerSecond: 1, burst: 1 }, clock.now, { maxKeys: 3 });
    for (const key of ["a", "b", "c", "d"]) bucket.take(key);
    expect(bucket.size()).toBeLessThanOrEqual(3);
  });
});

describe("window counter", () => {
  it("counts hits in the last window only", () => {
    const clock = fakeClock();
    const counter = createWindowCounter({ limit: 3, windowMs: 60_000 }, clock.now);
    expect([counter.hit("k"), counter.hit("k"), counter.hit("k"), counter.hit("k")]).toEqual([true, true, true, false]);
    clock.advance(60_001);
    expect(counter.hit("k")).toBe(true);
  });

  it("over() reports without counting", () => {
    const clock = fakeClock();
    const counter = createWindowCounter({ limit: 1, windowMs: 1_000 }, clock.now);
    expect(counter.over("k")).toBe(false);
    counter.hit("k");
    expect(counter.over("k")).toBe(true);
  });
});
