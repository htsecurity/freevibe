/**
 * The hub stream `/app/api/events` (web spec §2.7 HostEvent): projects, hub prompts (folder gate, the
 * S4 consents), project-opened / project-open-failed, restarts and shutdown. Numbered frames in a small
 * ring, replayed after `x-fv-last-event`; a seq that is gone replays as one `reset`. Every frame is
 * redacted by the caller's redactor before it is stored.
 */
import { redactValue, type TextRedactor } from "../agent/service/event-redact.js";
import type { HostEventWire, WireFrame } from "./protocol.js";

export const HUB_LOG_MAX_FRAMES = 1_000;

/** The hub stream's events (§2.7); the type lives in protocol.ts so the browser can import it. */
export type HostEvent = HostEventWire;

export interface HubEvents {
  publish(event: HostEvent): void;
  /** Frames after `after` (or one reset), then live ones; returns the unsubscribe. */
  subscribe(listener: (frame: WireFrame) => void, after?: number): () => void;
  lastSeq(): number;
}

export function createHubEvents(redactor: TextRedactor, clock: () => number = Date.now, maxFrames = HUB_LOG_MAX_FRAMES): HubEvents {
  let frames: readonly WireFrame[] = [];
  let seq = 0;
  let floor = 0;
  const listeners = new Set<(frame: WireFrame) => void>();
  return {
    publish(event) {
      seq += 1;
      const e = event.type === "prompt-open" ? { ...redactValue(event, redactor), prompt: { ...redactValue(event.prompt, redactor), id: event.prompt.id } } : redactValue(event, redactor);
      const frame: WireFrame = { seq, at: clock(), e };
      frames = [...frames, frame];
      if (frames.length > maxFrames) {
        floor = frames[frames.length - maxFrames - 1]?.seq ?? floor;
        frames = frames.slice(-maxFrames);
      }
      for (const listener of [...listeners]) listener(frame);
    },
    subscribe(listener, after) {
      if (after !== undefined) {
        if (!Number.isInteger(after) || after < floor || after > seq) listener({ seq, at: clock(), e: { type: "reset" } });
        else for (const frame of frames) if (frame.seq > after) listener(frame);
      }
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    lastSeq: () => seq,
  };
}
