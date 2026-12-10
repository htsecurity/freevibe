/**
 * Timing checks that hold on a busy machine. `pnpm check` runs every test file in parallel workers, often
 * next to other jobs, so wall-clock time measures the queue for a core as much as the code: a linear
 * function went past its 250 ms bound, and a 4x size ratio past 9, with only scheduler delay added.
 *
 * These checks measure CPU time instead (process.cpuUsage, user + system): the work the code itself did.
 * A backtracking matcher or a quadratic loop is CPU work, so the property each test protects is kept,
 * while time spent waiting for a core is not counted. CPU time still rises somewhat under load (shared
 * caches, clock speed), so the fastest of a few runs counts.
 *
 * Assumes one process per test file (vitest's default forks pool, which this project uses): under a threads
 * pool process.cpuUsage would also count other files' work, which over-counts and fails rather than passes.
 */

/** Runs per timing check: one slow run is absorbed, a slow implementation still fails every run. */
export const TIMING_ATTEMPTS = 3;

/**
 * A CPU-heavy test (a fuzz corpus, a long simulated session, repeated timed runs) can pass the default
 * 15 s timeout when the machine is loaded. Its property does not depend on wall-clock speed.
 */
export const HEAVY_TEST_TIMEOUT_MS = 60_000;

/** Pairs of batches per growth measure: the fastest of each size counts. */
const GROWTH_PAIRS = 5;

/**
 * CPU time one batch of runs must reach before it counts. Windows counts process CPU time in ticks of about
 * 15.6 ms, so a single short run reads 0 ms (the ratio was Infinity on windows-latest). 100 ms is six ticks or
 * more, so a batch reads within about a sixth of its real time: linear (about 4) stays under 6 and quadratic
 * (about 16) above 11, either side of the usual bound of 9.
 */
export const MIN_BATCH_MS = 100;

/** Runs per batch at most: a run that never registers CPU time is an error, not an endless loop. */
const MAX_BATCH_RUNS = 2 ** 20;

/** CPU time this process has used, in milliseconds (worker threads included). */
export function cpuMs(): number {
  const usage = process.cpuUsage();
  return (usage.user + usage.system) / 1_000;
}

export interface Timed<T> {
  /** The fastest run's CPU time, in milliseconds. */
  readonly ms: number;
  /** What the last run returned. */
  readonly result: T;
}

/** The fastest (in CPU time) of up to `attempts` runs of `run`, stopping at the first run under `boundMs`. */
export async function fastestRun<T>(run: () => T | Promise<T>, boundMs: number, attempts: number = TIMING_ATTEMPTS): Promise<Timed<T>> {
  if (attempts < 1) throw new RangeError("fastestRun needs at least one attempt");
  let best = Number.POSITIVE_INFINITY;
  let result: T | undefined;
  for (let attempt = 0; attempt < attempts && best >= boundMs; attempt += 1) {
    const started = cpuMs();
    result = await run();
    best = Math.min(best, cpuMs() - started);
  }
  return { ms: best, result: result as T };
}

/** The lowest of up to `attempts` values of `measure`, stopping at the first one under `bound`. */
export function lowestOf(measure: () => number, bound: number, attempts: number = TIMING_ATTEMPTS): number {
  let best = Number.POSITIVE_INFINITY;
  for (let attempt = 0; attempt < attempts && best >= bound; attempt += 1) best = Math.min(best, measure());
  return best;
}

/**
 * How many times more CPU time `run` takes on `large` than on `small`. Each size is first given a batch size
 * (runs doubled until one batch takes MIN_BATCH_MS of CPU time), then batches of the two sizes are timed in
 * turn and the fastest per-run mean of each size counts. The lowest of up to TIMING_ATTEMPTS ratios is
 * returned (stopping under `bound`). With `large` four times `small`, linear code is about 4 and quadratic
 * about 16. Throws, rather than returning Infinity or NaN, when a run takes no measurable CPU time.
 * `clock` is for the helper's own tests (a coarse fake clock); callers keep the default.
 */
export function growthRatio<T>(small: T, large: T, run: (input: T) => unknown, bound: number, clock: () => number = cpuMs): number {
  const batch = (input: T, runs: number): number => {
    const started = clock();
    for (let i = 0; i < runs; i += 1) run(input);
    return clock() - started;
  };
  const batchRuns = (input: T): number => {
    for (let runs = 1; runs <= MAX_BATCH_RUNS; runs *= 2) {
      if (batch(input, runs) >= MIN_BATCH_MS) return runs;
    }
    throw new Error(`growthRatio: ${MAX_BATCH_RUNS} runs took no measurable CPU time (the clock did not reach ${MIN_BATCH_MS} ms)`);
  };
  const smallRuns = batchRuns(small);
  const largeRuns = batchRuns(large);
  const ratio = (): number => {
    // A coarse CPU clock (about 15.6 ms on Windows) can read 0 for one batch even after calibration; such a pair says
    // nothing, so it is dropped. Only when every pair reads 0 does the helper throw.
    const pairs = Array.from({ length: GROWTH_PAIRS }, () => ({ large: batch(large, largeRuns) / largeRuns, small: batch(small, smallRuns) / smallRuns }))
      .filter((pair) => pair.small > 0 && pair.large > 0);
    const smallMs = pairs.length === 0 ? 0 : Math.min(...pairs.map((pair) => pair.small));
    if (!(smallMs > 0)) throw new Error("growthRatio: a calibrated batch read 0 ms of CPU time");
    return Math.min(...pairs.map((pair) => pair.large)) / smallMs;
  };
  return lowestOf(ratio, bound);
}
