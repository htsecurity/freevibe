/**
 * D19 "up to 3 attempts per Conectar dialog", held by the server: the key body has no dialog id, so a
 * dialog is one series of rejected attempts by one app session for one provider. A series ends after
 * `KEY_ATTEMPT_WINDOW_MS` with no attempt, or when a key is saved. After the third rejection the server
 * refuses further attempts until the series ends, so a reopened dialog cannot bypass the limit.
 * An attempt is reserved before its key is checked, so concurrent saves cannot all pass `left()` before
 * the first rejection is counted; `fail` turns the reservation into a rejection, `release` returns it.
 */

export const MAX_KEY_ATTEMPTS = 3;
export const KEY_ATTEMPT_WINDOW_MS = 10 * 60_000;
const MAX_SERIES = 1_024;

export interface KeyAttempts {
  /** Attempts left now, counting those in flight (0 = refused until the series ends). */
  left(session: string, provider: string): number;
  /** Takes one attempt before the key is checked; false when none is left. */
  reserve(session: string, provider: string): boolean;
  /** Gives back a reserved attempt whose key was never judged (a failed save, an earlier refusal). */
  release(session: string, provider: string): void;
  /** Records a rejected attempt (using its reservation); returns the attempts left. */
  fail(session: string, provider: string): number;
  /** A saved key ends the series. */
  succeed(session: string, provider: string): void;
}

interface Series {
  readonly failures: number;
  readonly lastAt: number;
}

export function createKeyAttempts(clock: () => number): KeyAttempts {
  let series = new Map<string, Series>();
  let inFlight = new Map<string, number>();
  const keyOf = (session: string, provider: string): string => `${session}\u0000${provider}`;
  const flying = (key: string): number => inFlight.get(key) ?? 0;
  const setFlying = (key: string, count: number): void => {
    inFlight = new Map([...inFlight].filter(([other]) => other !== key));
    if (count > 0) inFlight = new Map([...inFlight, [key, count]]);
  };

  const live = (key: string): Series | undefined => {
    const found = series.get(key);
    return found !== undefined && clock() - found.lastAt < KEY_ATTEMPT_WINDOW_MS ? found : undefined;
  };
  const without = (key: string): Map<string, Series> => new Map([...series].filter(([other]) => other !== key));
  const failures = (key: string): number => live(key)?.failures ?? 0;
  const left = (key: string): number => Math.max(0, MAX_KEY_ATTEMPTS - failures(key) - flying(key));
  return {
    left: (session, provider) => left(keyOf(session, provider)),
    reserve(session, provider) {
      const key = keyOf(session, provider);
      if (left(key) === 0) return false;
      setFlying(key, flying(key) + 1);
      return true;
    },
    release(session, provider) {
      const key = keyOf(session, provider);
      setFlying(key, flying(key) - 1);
    },
    fail(session, provider) {
      const key = keyOf(session, provider);
      setFlying(key, flying(key) - 1);
      const count = failures(key) + 1;
      const kept = [...without(key)].slice(-(MAX_SERIES - 1));
      series = new Map([...kept, [key, { failures: count, lastAt: clock() }]]);
      return Math.max(0, MAX_KEY_ATTEMPTS - count);
    },
    succeed(session, provider) {
      const key = keyOf(session, provider);
      setFlying(key, flying(key) - 1);
      series = without(key);
    },
  };
}
