import { randomBytes } from "node:crypto";
import type { TurnSummary } from "../types.js";

/**
 * The type-ahead queue (web spec §1.3, D9): messages typed while a turn runs, sent in order as the next
 * inputs. Pure and client-free, so the TUI and the web service keep one queue rule; the TUI's input-box
 * wiring and its sanitized previews stay in src/app/type-ahead.ts.
 */

/** How a turn ended, for holdAfter. */
export interface TurnOutcome {
  /** Esc / Ctrl+C aborted the turn's signal. */
  readonly aborted: boolean;
  readonly stoppedBy?: TurnSummary["stoppedBy"];
  /** The turn threw instead of returning a summary. */
  readonly threw?: boolean;
}

/** A turn finished on its own: queued messages may be sent. */
export function turnFinished(outcome: TurnOutcome): boolean {
  return !outcome.aborted && outcome.threw !== true && (outcome.stoppedBy === undefined || outcome.stoppedBy === "done");
}

/** `!command` input (the user's own shell command); the input classifier (app/slash.ts) uses this too. */
export function isShellInput(text: string): boolean {
  return text.trim().startsWith("!");
}

/** What drain time knows (F15): the tracker's write count now, and whether a `!` would run on the host. */
export interface DrainState {
  readonly writes: number;
  readonly shellOnHost: boolean;
}

/** The next queued message, or (F15) the held rest of the queue as one draft. */
export type Drained = { readonly kind: "item"; readonly text: string } | { readonly kind: "held"; readonly draft: string };

interface QueuedItem {
  readonly text: string;
  /** ChangeTracker.writes() when it was typed. */
  readonly writes: number;
  /** Opaque, random: how a client names it to remove it (web spec §2.4 `DELETE /queue/:itemId`). */
  readonly id: string;
}

/** One queued message and its id, oldest first. */
export interface QueuedEntry {
  readonly id: string;
  readonly text: string;
}

const newItemId = (): string => randomBytes(16).toString("base64url");

/**
 * Messages typed while a turn runs. They go through the normal input classifier when sent (so `/estado`
 * still runs). The list is replaced, never mutated in place.
 */
export class TypeAheadQueue {
  #items: readonly QueuedItem[] = [];

  /** Queues a message with the tracker's write count at the moment it was typed; a blank one is ignored. */
  push(text: string, writes = 0): void {
    if (text.trim() === "") return;
    this.#items = [...this.#items, { text, writes, id: newItemId() }];
  }

  /** The queued messages with their ids, oldest first. */
  entries(): readonly QueuedEntry[] {
    return this.#items.map(({ id, text }) => ({ id, text }));
  }

  /** Drops the item with this id; returns its position (0-based), or -1 when none has it. */
  remove(id: string): number {
    const index = this.#items.findIndex((item) => item.id === id);
    if (index >= 0) this.#items = this.#items.filter((_item, at) => at !== index);
    return index;
  }

  /** Takes the oldest queued message out, if any. */
  shift(): string | undefined {
    const [first, ...rest] = this.#items;
    if (first === undefined) return undefined;
    this.#items = rest;
    return first.text;
  }

  /**
   * The next message to send. A queued `!` that would run on the host after the AI wrote something since
   * it was typed is not sent (F15): the user typed it before those writes, so it does not cover the new
   * code. It and every later message come back as one draft instead.
   */
  take(now: DrainState): Drained | undefined {
    const [first] = this.#items;
    if (first === undefined) return undefined;
    if (now.shellOnHost && isShellInput(first.text) && now.writes > first.writes) {
      const draft = this.#items.map((item) => item.text).join("\n");
      this.#items = [];
      return { kind: "held", draft };
    }
    this.#items = this.#items.slice(1);
    return { kind: "item", text: first.text };
  }

  /** The queued messages, oldest first. */
  items(): readonly string[] {
    return this.#items.map((item) => item.text);
  }

  /**
   * After a turn that did not finish (Esc, a denied prompt, an error, a limit), the queued messages are
   * not sent: they are taken out and returned as one draft for the input box, so the user can edit or
   * drop them. Undefined (and the queue untouched) when the turn finished or nothing was queued.
   */
  holdAfter(outcome: TurnOutcome): string | undefined {
    if (turnFinished(outcome) || this.#items.length === 0) return undefined;
    const draft = this.items().join("\n");
    this.#items = [];
    return draft;
  }
}
