/**
 * The session's thoughts (web spec §1.4 thoughts, P09): the one rule both clients keep them by, moved out
 * of the TUI's AnswerPrinter. A request's reasoning chunks join into the pending thought, whose clock
 * starts when the request was sent; ending the step stores it, and a second thought in the same step
 * merges into the first, so one model step is one thought. The last MAX_THOUGHTS are kept, each capped
 * at MAX_THOUGHT_TEXT characters. Text is kept raw: readers redact and strip it (the TUI's Ctrl+T, the
 * service's thoughts()). Pure apart from the clock it is given.
 */

export interface Thought {
  readonly text: string;
  readonly chars: number;
  readonly ms: number;
}

export const MAX_THOUGHTS = 20;
export const MAX_THOUGHT_TEXT = 48_000;

interface PendingThought {
  readonly text: string;
  readonly chars: number;
  readonly start: number;
  readonly end: number;
}

export class ThoughtLog {
  readonly #now: () => number;
  #pending: PendingThought | undefined;
  #stepStored = false;
  #thoughts: readonly Thought[] = [];
  /** When the current request was sent: a thought's clock starts here, not at its first chunk. */
  #requestStart: number | undefined;

  constructor(now: () => number) {
    this.#now = now;
  }

  /** The kept thoughts, oldest first. */
  get thoughts(): readonly Thought[] {
    return this.#thoughts;
  }

  /** Characters of the thought still pending in this step. */
  get pendingChars(): number {
    return this.#pending?.chars ?? 0;
  }

  /** When the pending thought started; undefined when none. */
  get pendingSince(): number | undefined {
    return this.#pending?.start;
  }

  /** A request was sent (the loop's `attempt` event). */
  attempt(): void {
    this.#requestStart = this.#now();
  }

  reasoning(chars: number, text: string | undefined): void {
    const now = this.#now();
    const previous = this.#pending;
    const joined = `${previous?.text ?? ""}${text ?? ""}`.slice(-MAX_THOUGHT_TEXT);
    const start = previous?.start ?? this.#requestStart ?? now;
    this.#requestStart = undefined;
    this.#pending = { text: joined, chars: (previous?.chars ?? 0) + chars, start, end: now };
  }

  /** Stores the pending thought (merged into the step's first one); returns it as stored, if there was one. */
  flush(): Thought | undefined {
    const pending = this.#pending;
    this.#pending = undefined;
    if (pending === undefined || pending.chars <= 0) return undefined;
    const thought: Thought = { text: pending.text, chars: pending.chars, ms: Math.max(0, pending.end - pending.start) };
    const last = this.#thoughts.at(-1);
    if (this.#stepStored && last !== undefined) {
      const merged = { text: `${last.text}${thought.text}`.slice(-MAX_THOUGHT_TEXT), chars: last.chars + thought.chars, ms: last.ms + thought.ms };
      this.#thoughts = [...this.#thoughts.slice(0, -1), merged];
      return thought;
    }
    this.#stepStored = true;
    this.#thoughts = [...this.#thoughts, thought].slice(-MAX_THOUGHTS);
    return thought;
  }

  /** A model step ended (a tool call, a new answer, the turn's end): the next thought starts a new one. */
  endStep(): void {
    this.flush();
    this.#stepStored = false;
  }
}

/** `/pensamiento n` and Alt+T: the n-th thought from the end (1 = the last), clamped; undefined when none. */
export function thoughtAt(thoughts: readonly Thought[], n: number): { readonly index: number; readonly total: number; readonly thought: Thought } | undefined {
  const total = thoughts.length;
  if (total === 0) return undefined;
  const index = Math.min(Math.max(1, Math.trunc(n) || 1), total);
  const thought = thoughts[total - index];
  return thought === undefined ? undefined : { index, total, thought };
}
