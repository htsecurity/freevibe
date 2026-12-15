import { redactEvent } from "./event-redact.js";
import { alreadyHeld } from "./step-text.js";
import { createTextHoldBack } from "./text-hold-back.js";
/**
 * The service's event pipeline (web spec §1.2 event-pipeline.ts, §1.4 "Redaction", D26): every event
 * is redacted (redactEvent), text deltas and reasoning text go through their own TextHoldBack (S2-R1-01),
 * and each frame is numbered and stored in the EventLog before any subscriber sees it. The caller
 * broadcasts the frames it returns.
 *
 * Reasoning: each `reasoning` event is forwarded at once with its `chars` (the live thinking counter) and
 * `text` only when the hold-back releases some; the held rest goes out at the step's end as a
 * `{chars: 0, text}` frame. Text deltas do not end the thought: the TUI joins a step's reasoning into one
 * thought across interleaved text (answer-printer.ts), so a secret split around a text delta stays whole.
 */
export { EventLog, EVENT_LOG_MAX_BYTES, EVENT_LOG_MAX_FRAMES, EVENT_LOG_MAX_PINNED_BYTES } from "./event-log.js";
export { redactAgentEvent, redactArgs, redactEvent, redactOutput, redactText, redactValue } from "./event-redact.js";
export { createTextHoldBack, MIN_HOLD_BACK } from "./text-hold-back.js";
/** The core events that end a step's text. */
const ENDS_STEP = new Set(["answer", "tool-start", "turn-end", "error"]);
export function createEventPipeline(options) {
    const clock = options.clock ?? Date.now;
    // Each step builds its hold-backs from the current redactor, so a key added by a restart is held too.
    let textHold;
    let reasoningHold;
    const record = (e) => {
        const session = options.session?.();
        return options.log.append(redactEvent(e, options.redactor()), { at: clock(), ...(session !== undefined ? { session } : {}) });
    };
    // Held text is already redacted by TextHoldBack; redactEvent runs again on the frame (idempotent).
    const textFrames = (text) => (text === "" ? [] : [record({ type: "text", text })]);
    const reasoningFrame = (chars, text) => record({ type: "agent", event: { type: "reasoning", chars, ...(text !== "" ? { text } : {}) } });
    const flush = () => {
        const thought = reasoningHold?.flush() ?? "";
        const rest = textHold?.flush() ?? "";
        reasoningHold = undefined;
        textHold = undefined;
        return [...(thought === "" ? [] : [reasoningFrame(0, thought)]), ...textFrames(rest)];
    };
    return {
        agent(event) {
            if (event.type === "text") {
                const redactor = options.redactor();
                // Native tools end steps outside this loop. Don't hold back the same
                // text twice. textFrames still sanitizes every field before the wire.
                if (!textHold && alreadyHeld(event, redactor))
                    return textFrames(event.text);
                textHold ??= createTextHoldBack(redactor);
                return textFrames(textHold.push(event.text));
            }
            if (event.type === "reasoning" && event.text !== undefined) {
                reasoningHold ??= createTextHoldBack(options.redactor());
                return [reasoningFrame(event.chars, reasoningHold.push(event.text))];
            }
            const before = ENDS_STEP.has(event.type) ? flush() : [];
            return [...before, record({ type: "agent", event })];
        },
        service: (event) => record(event),
        flush,
    };
}
