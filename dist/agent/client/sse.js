/**
 * Server-sent events decoder (WHATWG event-stream rules) for the agent's loopback client.
 *
 * Bytes may be cut anywhere: inside a UTF-8 sequence, between the CR and LF of a line end, or in
 * the middle of a field. Lines end with CRLF, LF or CR. Comments (`:`) and `id`/`retry` fields are
 * ignored. A message is dispatched on a blank line; at the end of input, a last message without its
 * blank line (or even its final newline) is still dispatched, because some servers omit it.
 */
const DEFAULT_EVENT = "message";
const EMPTY_PENDING = { event: DEFAULT_EVENT, data: [] };
/** Applies one complete line to the pending message; returns the new pending state and any message it dispatched. */
function applyLine(pending, line) {
    if (line === "") {
        if (pending.data.length === 0)
            return { pending: EMPTY_PENDING };
        return { pending: EMPTY_PENDING, message: { event: pending.event, data: pending.data.join("\n") } };
    }
    if (line.startsWith(":"))
        return { pending };
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    const raw = colon === -1 ? "" : line.slice(colon + 1);
    const value = raw.startsWith(" ") ? raw.slice(1) : raw;
    if (field === "data")
        return { pending: { ...pending, data: [...pending.data, value] } };
    if (field === "event")
        return { pending: { ...pending, event: value || DEFAULT_EVENT } };
    return { pending };
}
/**
 * Splits new text into complete lines; returns them and the unfinished tail. `skipLeadingLf` drops an
 * LF that ends a CR from the previous text. Only the new text is scanned, so one long line fed in many
 * pieces costs linear time.
 */
function splitLines(text, skipLeadingLf) {
    const lines = [];
    let start = skipLeadingLf && text.startsWith("\n") ? 1 : 0;
    let index = start;
    while (index < text.length) {
        const char = text.charCodeAt(index);
        if (char !== 0x0a && char !== 0x0d) {
            index += 1;
            continue;
        }
        lines.push(text.slice(start, index));
        const crlf = char === 0x0d && text.charCodeAt(index + 1) === 0x0a;
        index += crlf ? 2 : 1;
        start = index;
    }
    const endedWithCr = text.length > 0 && start === text.length && text.charCodeAt(text.length - 1) === 0x0d;
    return { lines, rest: text.slice(start), endedWithCr };
}
/** A fresh decoder. Its state is private and only changes through `push` and `end`. */
export function createSseDecoder() {
    const textDecoder = new TextDecoder("utf-8");
    /** Pieces of the unfinished line, joined only once its end arrives (a private buffer, appended in place). */
    let carry = [];
    let carryChars = 0;
    let pendingChars = 0;
    let afterCr = false;
    let pending = EMPTY_PENDING;
    const feed = (lines) => {
        const out = [];
        for (const line of lines) {
            const next = applyLine(pending, line);
            pending = next.pending;
            pendingChars = next.message || next.pending.data.length === 0 ? 0 : pendingChars + line.length;
            if (next.message)
                out.push(next.message);
        }
        return out;
    };
    const consume = (text) => {
        if (text === "")
            return [];
        // An LF right after a CR that ended the previous text closes the same line.
        const split = splitLines(text, afterCr && carry.length === 0);
        afterCr = split.endedWithCr;
        const [first, ...others] = split.lines;
        if (first === undefined) {
            if (split.rest !== "")
                carry.push(split.rest);
            carryChars += split.rest.length;
            return [];
        }
        const lines = [[...carry, first].join(""), ...others];
        carry = split.rest === "" ? [] : [split.rest];
        carryChars = split.rest.length;
        return feed(lines);
    };
    return {
        push: (bytes) => consume(textDecoder.decode(bytes, { stream: true })),
        end: () => {
            const out = consume(textDecoder.decode());
            const tail = carry.length === 0 ? [] : [carry.join("")];
            carry = [];
            carryChars = 0;
            return [...out, ...feed([...tail, ""])];
        },
        buffered: () => carryChars + pendingChars,
    };
}
