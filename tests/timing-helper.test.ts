import { describe, expect, it } from "vitest";
import { growthRatio, HEAVY_TEST_TIMEOUT_MS } from "./helpers/timing.js";

/** Windows counts process CPU time in ticks of about 15.6 ms: a run shorter than a tick often reads 0 ms. */
const WINDOWS_TICK_MS = 15.625;
const BOUND = 9;

/** A fake CPU clock that only moves in whole ticks, and a run that spends `costMs(input)` of fake CPU time. */
function coarseClock(costMs: (input: number) => number): { clock: () => number; run: (input: number) => void } {
  let spentMs = 0;
  return {
    clock: () => Math.floor(spentMs / WINDOWS_TICK_MS) * WINDOWS_TICK_MS,
    run: (input) => {
      spentMs += costMs(input);
    },
  };
}

/** Real CPU work: one pass over n items, or one pass per item (n² steps). The sink keeps the loops alive. */
let sink = 0;
function linearWork(n: number): void {
  for (let i = 0; i < n; i += 1) sink = (sink + i * 31) | 0;
}
function quadraticWork(n: number): void {
  for (let i = 0; i < n; i += 1) for (let j = 0; j < n; j += 1) sink = (sink + (i ^ j)) | 0;
}

describe("growthRatio", () => {
  it("measures a run shorter than one clock tick: linear reads about 4, not Infinity", () => {
    // The Windows CI failure: the small input took under a tick, read 0 ms, and the ratio was Infinity.
    const { clock, run } = coarseClock((n) => n * 0.005);
    const ratio = growthRatio(1_000, 4_000, run, BOUND, clock);
    expect(Number.isFinite(ratio)).toBe(true);
    expect(ratio).toBeGreaterThan(3);
    expect(ratio).toBeLessThan(BOUND);
  });

  it("still catches quadratic growth on a coarse clock", () => {
    const { clock, run } = coarseClock((n) => (n * n) / 200_000);
    expect(growthRatio(1_000, 4_000, run, BOUND, clock)).toBeGreaterThan(BOUND);
  });

  it("throws a clear error, never Infinity or NaN, when the clock does not move", () => {
    expect(() => growthRatio(1, 4, () => undefined, BOUND, () => 0)).toThrow(/no measurable CPU time/);
  });

  it(
    "tells real linear work from real quadratic work",
    () => {
      expect(growthRatio(200_000, 800_000, linearWork, BOUND)).toBeLessThan(BOUND);
      expect(growthRatio(300, 1_200, quadraticWork, BOUND)).toBeGreaterThan(BOUND);
      expect(sink).not.toBeNaN();
    },
    HEAVY_TEST_TIMEOUT_MS,
  );
});
