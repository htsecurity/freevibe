/**
 * The hub stream `/app/api/events` (web spec §2.7 HostEvent): projects, hub prompts (folder gate, the
 * S4 consents), project-opened / project-open-failed, restarts and shutdown. Numbered frames in a small
 * ring, replayed after `x-fv-last-event`; a seq that is gone replays as one `reset`. Every frame is
 * redacted by the caller's redactor before it is stored.
 */
import { redactValue } from "../agent/service/event-redact.js";
export const HUB_LOG_MAX_FRAMES = 1_000;
export function createHubEvents(redactor, clock = Date.now, maxFrames = HUB_LOG_MAX_FRAMES) {
    let frames = [];
    let seq = 0;
    let floor = 0;
    const listeners = new Set();
    return {
        publish(event) {
            seq += 1;
            const e = event.type === "prompt-open" ? { ...redactValue(event, redactor), prompt: { ...redactValue(event.prompt, redactor), id: event.prompt.id } } : redactValue(event, redactor);
            const frame = { seq, at: clock(), e };
            frames = [...frames, frame];
            if (frames.length > maxFrames) {
                floor = frames[frames.length - maxFrames - 1]?.seq ?? floor;
                frames = frames.slice(-maxFrames);
            }
            for (const listener of [...listeners])
                listener(frame);
        },
        subscribe(listener, after) {
            if (after !== undefined) {
                if (!Number.isInteger(after) || after < floor || after > seq)
                    listener({ seq, at: clock(), e: { type: "reset" } });
                else
                    for (const frame of frames)
                        if (frame.seq > after)
                            listener(frame);
            }
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
        lastSeq: () => seq,
    };
}
