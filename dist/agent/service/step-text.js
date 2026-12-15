import { createTextHoldBack } from "./text-hold-back.js";
import { findCut } from "./text-hold-back-cut.js";
import { stripTerminal } from "../../lib/sanitize.js";
// A local, immutable frame already passed through the very same hold-back on
// its way out of the native adapter. A field in provider JSON cannot opt in.
// Replaying / cloning an event or changing redactors takes the normal path.
const checked = new WeakMap();
export const alreadyHeld = (event, redactor) => checked.get(event) === redactor;
/**
 * Native clients own their tool loop. A message followed by an actual tool
 * call is a complete step even when no LF arrived. The adapter guarantees a
 * line break between steps. Keep an unclosed escape, key block or possible
 * multiline credential in the same window as the next message.
 */
export function stepText(redactor, emit) {
    const hold = createTextHoldBack({
        redact: text => redactor.redactCommandOutput(text),
        get longestSecret() { return redactor.longestSecret; },
    });
    const publish = (text) => {
        if (!text)
            return;
        const frame = Object.freeze({ type: "text", text });
        checked.set(frame, redactor);
        emit(frame);
    };
    let segment = "";
    let checkedLength = 0;
    let retryAt = 0;
    return {
        add(chunk) {
            segment += chunk;
            publish(hold.push(chunk));
        },
        boundary() {
            if (!segment || checkedLength === segment.length || segment.length < retryAt)
                return;
            checkedLength = segment.length;
            const line = segment.endsWith("\n") ? segment : segment + "\n";
            if (findCut(line, line.length) !== line.length || !redactor.canEndLine?.(stripTerminal(segment))) {
                // A very long open block with many tool events must not cost O(n²).
                if (segment.length > 8192)
                    retryAt = segment.length + Math.floor(segment.length / 4);
                return;
            }
            publish(hold.flush());
            segment = "";
            checkedLength = retryAt = 0;
            return true;
        },
        end() {
            publish(hold.flush());
            segment = "";
        },
    };
}
