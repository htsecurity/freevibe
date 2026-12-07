import type { TurnSummary } from "../agent/types.js";
import type { SafeText } from "../lib/safe-text.js";
import type { InputResult } from "../tui/screen.js";
import { label as safeLabel } from "./views/format.js";

/** Characters of a queued message shown under the status line. */
const PREVIEW_CHARS = 200;

/** How a turn ended, for holdAfter. */
export interface TurnOutcome {
  /** Esc / Ctrl+C aborted the turn's signal. */
  readonly aborted: boolean;
  readonly stoppedBy?: TurnSummary["stoppedBy"];
  /** The turn threw instead of returning a summary. */
  readonly threw?: boolean;
}

/**
 * Messages typed while a turn runs (type-ahead). They are sent in order as the next inputs, before the
 * input box opens again, and go through the normal input classifier (so `/estado` still runs).
 */
export class TypeAheadQueue {
  #items: readonly string[] = [];

  /** Queues a message; a blank one is ignored. */
  push(text: string): void {
    if (text.trim() === "") return;
    this.#items = [...this.#items, text];
  }

  /** The oldest queued message as a submit, else whatever `read` (the input box) returns. */
  async next(read: () => Promise<InputResult>): Promise<InputResult> {
    const [first, ...rest] = this.#items;
    if (first === undefined) return read();
    this.#items = rest;
    return { kind: "submit", text: first };
  }

  /**
   * After a turn that did not finish (Esc, a denied prompt, an error, a limit), the queued messages are
   * not sent: they are taken out and returned as one draft for the input box, so the user can edit or
   * drop them. Undefined (and the queue untouched) when the turn finished or nothing was queued.
   */
  holdAfter(outcome: TurnOutcome): string | undefined {
    const finished = !outcome.aborted && outcome.threw !== true && (outcome.stoppedBy === undefined || outcome.stoppedBy === "done");
    if (finished || this.#items.length === 0) return undefined;
    const draft = this.#items.join("\n");
    this.#items = [];
    return draft;
  }

  /** One sanitized row per queued message, for the live region. */
  previews(): readonly SafeText[] {
    return this.#items.map((text) => safeLabel(text.replace(/\s+/gu, " "), PREVIEW_CHARS));
  }
}
