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

/** Pairs of runs per growth measure: the fastest of each size counts. */
const GROWTH_PAIRS = 5;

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
 * How many times more CPU time `run` takes on `large` than on `small`: the two are timed in turn, each size
 * counts its fastest run, and the lowest of up to TIMING_ATTEMPTS ratios is returned (stopping under
 * `bound`). With `large` four times `small`, linear code is about 4 and quadratic about 16.
 */
export function growthRatio<T>(small: T, large: T, run: (input: T) => unknown, bound: number): number {
  const time = (input: T): number => {
    const started = cpuMs();
    run(input);
    return cpuMs() - started;
  };
  const ratio = (): number => {
    time(small);
    time(large);
    const pairs = Array.from({ length: GROWTH_PAIRS }, () => ({ large: time(large), small: time(small) }));
    return Math.min(...pairs.map((pair) => pair.large)) / Math.min(...pairs.map((pair) => pair.small));
  };
  return lowestOf(ratio, bound);
}
