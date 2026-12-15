import { loopNoticeOf } from "../history.js";
import { redactText, redactValue } from "./event-redact.js";
function itemOf(entry, id, redactor) {
    const loop = loopNoticeOf(entry);
    if (loop !== undefined)
        return { id, kind: "notice", notice: redactValue({ kind: "loop-detected", ...loop }, redactor) };
    if (entry.role === "user")
        return { id, kind: "user", text: redactText(entry.text, redactor),
            ...(entry.during ? { during: entry.during, after: entry.after ?? 0 } : {}) };
    if (entry.role === "assistant" && entry.text)
        return { id, kind: "assistant", text: redactText(entry.text, redactor), origin: redactValue(entry.origin, redactor) };
    return undefined;
}
/** The transcript items of a stored history, and its handoff block last. */
export function transcriptFromHistory(entries, redactor, handoff) {
    const items = entries.flatMap((entry, index) => itemOf(entry, `h${index}`, redactor) ?? []);
    return handoff ? [...items, { id: "handoff", kind: "handoff", handoff: redactValue(handoff, redactor) }] : items;
}
