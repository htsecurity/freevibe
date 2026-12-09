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
export function createKeyAttempts(clock) {
    let series = new Map();
    let inFlight = new Map();
    const keyOf = (session, provider) => `${session}\u0000${provider}`;
    const flying = (key) => inFlight.get(key) ?? 0;
    const setFlying = (key, count) => {
        inFlight = new Map([...inFlight].filter(([other]) => other !== key));
        if (count > 0)
            inFlight = new Map([...inFlight, [key, count]]);
    };
    const live = (key) => {
        const found = series.get(key);
        return found !== undefined && clock() - found.lastAt < KEY_ATTEMPT_WINDOW_MS ? found : undefined;
    };
    const without = (key) => new Map([...series].filter(([other]) => other !== key));
    const failures = (key) => live(key)?.failures ?? 0;
    const left = (key) => Math.max(0, MAX_KEY_ATTEMPTS - failures(key) - flying(key));
    return {
        left: (session, provider) => left(keyOf(session, provider)),
        reserve(session, provider) {
            const key = keyOf(session, provider);
            if (left(key) === 0)
                return false;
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
