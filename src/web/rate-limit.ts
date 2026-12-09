/**
 * SC-22 limiters, on an injected clock. A token bucket per key (per app session: mutating requests) and a
 * sliding window counter per key (per minute: mint, exchange failures, token requests). Both keep at most
 * `maxKeys` keys and drop the stalest first, so another client cannot grow them without bound.
 */

export type Clock = () => number;

export interface BucketSpec {
  readonly ratePerSecond: number;
  readonly burst: number;
}

export interface WindowSpec {
  readonly limit: number;
  readonly windowMs: number;
}

export interface LimiterOptions {
  readonly maxKeys?: number;
}

export interface TokenBucket {
  /** Takes one token for `key`; false when the bucket is empty. */
  take(key: string): boolean;
  size(): number;
}

export interface WindowCounter {
  /** Records one hit for `key` and returns true, or returns false without recording when at the limit. */
  hit(key: string): boolean;
  /** True when `key` is at the limit (nothing recorded). */
  over(key: string): boolean;
}

const DEFAULT_MAX_KEYS = 1_024;

interface BucketState {
  readonly tokens: number;
  readonly at: number;
}

/** Drops the oldest keys (insertion order is refreshed on every write) until the map has room for one more. */
function makeRoom<T>(map: Map<string, T>, maxKeys: number): void {
  for (const key of map.keys()) {
    if (map.size < maxKeys) return;
    map.delete(key);
  }
}

export function createTokenBucket(spec: BucketSpec, clock: Clock, options: LimiterOptions = {}): TokenBucket {
  const maxKeys = options.maxKeys ?? DEFAULT_MAX_KEYS;
  const states = new Map<string, BucketState>();
  return {
    take(key) {
      const now = clock();
      const previous = states.get(key);
      const refilled = previous === undefined ? spec.burst : Math.min(spec.burst, previous.tokens + ((now - previous.at) / 1_000) * spec.ratePerSecond);
      states.delete(key);
      makeRoom(states, maxKeys);
      if (refilled < 1) {
        states.set(key, { tokens: refilled, at: now });
        return false;
      }
      states.set(key, { tokens: refilled - 1, at: now });
      return true;
    },
    size: () => states.size,
  };
}

export function createWindowCounter(spec: WindowSpec, clock: Clock, options: LimiterOptions = {}): WindowCounter {
  const maxKeys = options.maxKeys ?? DEFAULT_MAX_KEYS;
  const hits = new Map<string, readonly number[]>();
  const recent = (key: string): readonly number[] => {
    const since = clock() - spec.windowMs;
    return (hits.get(key) ?? []).filter((at) => at > since);
  };
  return {
    hit(key) {
      const kept = recent(key);
      hits.delete(key);
      makeRoom(hits, maxKeys);
      if (kept.length >= spec.limit) {
        hits.set(key, kept);
        return false;
      }
      hits.set(key, [...kept, clock()]);
      return true;
    },
    over: (key) => recent(key).length >= spec.limit,
  };
}
