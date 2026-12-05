import type { FailureKind } from "./retry.js";

export interface CooldownEntry {
  key: string;
  until: number;
  reason: FailureKind;
}

export type Clock = () => number;

/** Keys: a whole provider ("p:groq") or one model on it ("m:groq/llama-3.3-70b"). */
export function providerKey(provider: string): string {
  return `p:${provider}`;
}

export function modelKey(provider: string, model: string): string {
  return `m:${provider}/${model}`;
}

/**
 * Remembers which providers/models are benched and until when. State is private to the
 * instance and only changes through `bench`/`clear`, so the router stays easy to reason about.
 */
export class Cooldowns {
  readonly #entries = new Map<string, CooldownEntry>();
  readonly #clock: Clock;

  constructor(clock: Clock = Date.now) {
    this.#clock = clock;
  }

  bench(key: string, ms: number, reason: FailureKind): void {
    if (ms <= 0) return;
    const until = this.#clock() + ms;
    const existing = this.#entries.get(key);
    if (existing && existing.until >= until) return;
    this.#entries.set(key, { key, until, reason });
  }

  clear(key: string): void {
    this.#entries.delete(key);
  }

  /** Milliseconds left on the longest active bench that covers this provider/model. */
  remaining(provider: string, model: string): number {
    const now = this.#clock();
    const left = [providerKey(provider), modelKey(provider, model)].map((key) => {
      const entry = this.#entries.get(key);
      return entry ? entry.until - now : 0;
    });
    return Math.max(0, ...left);
  }

  active(): CooldownEntry[] {
    const now = this.#clock();
    return [...this.#entries.values()].filter((entry) => entry.until > now).map((entry) => ({ ...entry }));
  }
}
