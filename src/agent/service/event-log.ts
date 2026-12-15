import type { SeqEvent, ServiceEvent } from "./service-event.js";

/**
 * The replay buffer of one project's event stream (web spec §1.2 event-pipeline.ts, §2.8, SC-22). A
 * reconnecting client asks for the frames after the last seq it saw and rebuilds its view with the same
 * reducer as live frames, or gets `reset` and refetches /state.
 *
 * - Ring: at most 5,000 frames and 4 MB (JSON bytes); the oldest go first.
 * - Coalescing: adjacent text deltas merge into one stored frame that takes the newest seq; consecutive
 *   status frames keep only the last. A replay from a seq inside a merged text run answers `reset`, so a
 *   client never gets text twice.
 * - Pinning: the running turn's frames (from `activity turn start` to `turn-end`) are exempt from the
 *   ring caps, so a tab that reloads mid-turn can rebuild it, up to a hard 16 MB per project (F10); past
 *   it the oldest frames go, and a replay from before them answers `reset`.
 *
 * Stored entries are immutable; the class keeps an array with a moving head so eviction stays O(1).
 */

export const EVENT_LOG_MAX_FRAMES = 5_000;
export const EVENT_LOG_MAX_BYTES = 4 * 1024 * 1024;
export const EVENT_LOG_MAX_PINNED_BYTES = 16 * 1024 * 1024;
/** Evicted slots kept at the head of the array before it is compacted. */
const COMPACT_AFTER = 1_024;

export interface EventLogLimits {
  readonly maxFrames: number;
  readonly maxBytes: number;
  readonly maxPinnedBytes: number;
}

export type Replay = { readonly kind: "frames"; readonly frames: readonly SeqEvent[] } | { readonly kind: "reset" };

export interface EventLogStats {
  readonly frames: number;
  readonly bytes: number;
  readonly pinnedFrames: number;
  readonly pinnedBytes: number;
}

interface Entry {
  readonly frame: SeqEvent;
  /** The first seq this stored frame stands for (lower than `frame.seq` after a merge). */
  readonly firstSeq: number;
  readonly bytes: number;
  readonly pinned: boolean;
}

const jsonBytes = (value: unknown): number => Buffer.byteLength(JSON.stringify(value), "utf8");

function opensTurn(e: ServiceEvent): boolean {
  return e.type === "activity" && e.kind === "turn" && e.state === "start";
}

function closesTurn(e: ServiceEvent): boolean {
  return (e.type === "agent" && e.event.type === "turn-end") || (e.type === "activity" && e.kind === "turn" && e.state === "end");
}

/** The entry the new frame replaces, when it merges with the last stored one. */
function merged(last: Entry | undefined, frame: SeqEvent, pinned: boolean): Entry | undefined {
  if (!last || last.pinned !== pinned || last.frame.session !== frame.session) return undefined;
  const before = last.frame.e;
  const next = frame.e;
  if (before.type === "text" && next.type === "text") {
    // The delta's JSON string minus its two quotes: what it adds to the merged frame.
    const added = jsonBytes(next.text) - 2;
    return { frame: { ...frame, e: { type: "text", text: before.text + next.text } }, firstSeq: last.firstSeq, bytes: last.bytes + added, pinned };
  }
  // A work frame is a complete snapshot of the same turn, including its compact action log.
  if(before.type==="info"&&next.type==="info"&&before.work&&next.work&&before.work.at===next.work.at&&before.work.owner===next.work.owner)
    return {frame,firstSeq:last.firstSeq,bytes:jsonBytes(frame),pinned};
  if (before.type === "status" && next.type === "status") return { frame, firstSeq: last.firstSeq, bytes: jsonBytes(frame), pinned };
  return undefined;
}

export class EventLog {
  readonly #limits: EventLogLimits;
  #entries: Entry[] = [];
  #head = 0;
  #seq = 0;
  /** Every seq up to this one was evicted. */
  #floor = 0;
  #bytes = 0;
  #pinnedBytes = 0;
  #turnStart: number | undefined;

  constructor(limits: Partial<EventLogLimits> = {}) {
    this.#limits = {
      maxFrames: limits.maxFrames ?? EVENT_LOG_MAX_FRAMES,
      maxBytes: limits.maxBytes ?? EVENT_LOG_MAX_BYTES,
      maxPinnedBytes: limits.maxPinnedBytes ?? EVENT_LOG_MAX_PINNED_BYTES,
    };
  }

  /** Numbers the event, stores it (merged where it may be) and returns the frame to send live. */
  append(e: ServiceEvent, meta: { readonly at: number; readonly session?: string }): SeqEvent {
    this.#seq += 1;
    const frame: SeqEvent = { seq: this.#seq, at: meta.at, ...(meta.session !== undefined ? { session: meta.session } : {}), e };
    if (opensTurn(e)) this.#turnStart = frame.seq;
    const pinned = this.#turnStart !== undefined;
    const last = this.#entries.length > this.#head ? this.#entries[this.#entries.length - 1] : undefined;
    const replacement = merged(last, frame, pinned);
    if (replacement && last) {
      this.#entries[this.#entries.length - 1] = replacement;
      this.#account(last, -1);
      this.#account(replacement, 1);
    } else {
      const entry: Entry = { frame, firstSeq: frame.seq, bytes: jsonBytes(frame), pinned };
      this.#entries.push(entry);
      this.#account(entry, 1);
    }
    if (closesTurn(e)) this.#unpin();
    this.#evict();
    return frame;
  }

  /** The frames after `after`, or `reset` when they are gone or `after` falls inside a merged text run. */
  replay(after: number): Replay {
    if (!Number.isInteger(after) || after < this.#floor || after > this.#seq) return { kind: "reset" };
    const index = this.#firstAfter(after);
    const first = this.#entries[index];
    if (first && first.frame.e.type === "text" && first.firstSeq <= after) return { kind: "reset" };
    return { kind: "frames", frames: this.#entries.slice(index).map((entry) => entry.frame) };
  }

  lastSeq(): number {
    return this.#seq;
  }

  /** The seq that opened the running turn, while one runs. */
  turnStartSeq(): number | undefined {
    return this.#turnStart;
  }

  stats(): EventLogStats {
    const live = this.#entries.slice(this.#head);
    return { frames: live.length, bytes: this.#bytes, pinnedFrames: live.filter((entry) => entry.pinned).length, pinnedBytes: this.#pinnedBytes };
  }

  #account(entry: Entry, sign: 1 | -1): void {
    this.#bytes += sign * entry.bytes;
    if (entry.pinned) this.#pinnedBytes += sign * entry.bytes;
  }

  #unpin(): void {
    this.#turnStart = undefined;
    for (let index = this.#head; index < this.#entries.length; index += 1) {
      const entry = this.#entries[index];
      if (entry?.pinned) this.#entries[index] = { ...entry, pinned: false };
    }
    this.#pinnedBytes = 0;
  }

  #count(): number {
    return this.#entries.length - this.#head;
  }

  #evict(): void {
    const { maxFrames, maxBytes, maxPinnedBytes } = this.#limits;
    while ((this.#count() > maxFrames || this.#bytes > maxBytes) && this.#entries[this.#head]?.pinned === false) this.#dropOldest();
    while (this.#pinnedBytes > maxPinnedBytes && this.#count() > 1) this.#dropOldest();
    if (this.#head > COMPACT_AFTER && this.#head * 2 > this.#entries.length) {
      this.#entries = this.#entries.slice(this.#head);
      this.#head = 0;
    }
  }

  #dropOldest(): void {
    const entry = this.#entries[this.#head];
    if (!entry) return;
    this.#account(entry, -1);
    this.#floor = entry.frame.seq;
    this.#head += 1;
  }

  /** Index of the first stored frame with seq > after (binary search; seqs only grow). */
  #firstAfter(after: number): number {
    let low = this.#head;
    let high = this.#entries.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if ((this.#entries[mid]?.frame.seq ?? Number.POSITIVE_INFINITY) > after) high = mid;
      else low = mid + 1;
    }
    return low;
  }
}
