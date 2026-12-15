/**
 * The type-ahead model of a pending card (web spec §5.4 F3), a port of the TUI's select-list.ts
 * (openSelect, selectKey, arm) and rich-screen.ts (typingAhead, guardTyping) over browser keys. Pure:
 * `now` is passed in, so tests drive it with a fake clock.
 *
 * - A card opened while the user is typing ahead starts unarmed: nothing highlighted, Enter and digits do
 *   nothing; the first arrow after the guard arms it on the cancel option when offered (else the first).
 * - While armed, a lone digit answers that option, Enter the highlighted one; any other text (or a paste)
 *   unarms it, because the user is typing a message.
 * - Esc answers the cancel value at any time; it is the safe answer.
 * - A click counts only when the card is armed, its pointerdown came after arming and after the guard,
 *   and, for a mouse, the pointer moved inside the card after arming.
 */
const MAX_DIGIT = 9;
/** §5.4 rule 1: the composer holds text, or a key went into it (or into a card) within the typing pause. */
export function isTypingAhead(composerText, lastTypedAt, now, typingPauseMs) {
    return composerText !== "" || (lastTypedAt !== undefined && now - lastTypedAt < typingPauseMs);
}
function defaultIndex(card) {
    return Math.max(0, card.values.indexOf(card.defaultValue));
}
/** Opens a card: unarmed while typing; the long guard while typing or for a prompt restored at boot. */
export function openGuard(card, now, how, times) {
    const foreign = how.foreign === true;
    if (card.keyGuardMs === 0 && !foreign)
        return { index: defaultIndex(card), armed: true, openedAt: now, guardMs: 0, armedAt: now };
    const guardMs = how.typing || how.restored || foreign ? Math.max(card.keyGuardMs, times.typingKeyGuardMs) : card.keyGuardMs;
    if (how.typing || foreign)
        return { index: -1, armed: false, openedAt: now, guardMs, armedAt: Number.POSITIVE_INFINITY };
    return { index: defaultIndex(card), armed: true, openedAt: now, guardMs, armedAt: now };
}
/** §5.4 rule 4: the guard starts again at first paint, on window focus and when the page becomes visible. */
export function restartGuard(state, now) {
    return { ...state, openedAt: now };
}
function arm(card, state, now) {
    const cancel = card.values.indexOf(card.cancelValue);
    return { ...state, armed: true, index: cancel >= 0 ? cancel : 0, armedAt: now };
}
const unarm = (state) => ({ ...state, armed: false, index: -1, armedAt: Number.POSITIVE_INFINITY });
function digitValue(card, text) {
    if (!/^[1-9]$/u.test(text))
        return undefined;
    const digit = Number(text);
    return digit <= Math.min(MAX_DIGIT, card.values.length) ? card.values[digit - 1] : undefined;
}
function armedKey(card, state, key) {
    const last = Math.max(0, card.values.length - 1);
    switch (key.type) {
        case "char": {
            const chosen = [...key.text].length === 1 ? digitValue(card, key.text) : undefined;
            return chosen !== undefined ? { state, chosen } : { state: unarm(state), typed: true };
        }
        case "arrow":
            return { state: { ...state, index: Math.min(last, Math.max(0, state.index + key.dir)) } };
        case "enter": {
            const chosen = card.values[state.index];
            return chosen !== undefined ? { state, chosen } : { state };
        }
        default:
            return { state };
    }
}
/** Applies one key at `now`. */
export function guardKey(card, state, key, now) {
    if (key.type === "escape")
        return { state, chosen: card.cancelValue };
    if (key.type === "paste")
        return { state: unarm(state) };
    if (key.type === "deliberate")
        return { state: state.armed ? state : arm(card, state, now) };
    if (now < state.openedAt + state.guardMs)
        return key.type === "char" ? { state, typed: true } : { state };
    if (!state.armed) {
        if (key.type === "arrow")
            return { state: arm(card, state, now), focusCard: true };
        return key.type === "char" ? { state, typed: true } : { state };
    }
    return armedKey(card, state, key);
}
/** §5.4 rule 5: whether a click on an option answers. `pointer` is undefined for keyboard or assistive activation. */
export function clickCounts(state, pointer, now) {
    if (!state.armed)
        return false;
    const since = Math.max(state.armedAt, state.openedAt + state.guardMs);
    if (pointer === undefined)
        return now >= since;
    if (pointer.downAt < since)
        return false;
    return pointer.pointerType !== "mouse" || pointer.moved;
}
/** Fresh pointer intent is independent from unfinished typing. It never arms the keyboard.
 * A foreign card still requires the separate arming press. Checked for the same option at down and up. */
export function deliberatePointer(state, pointer, now, guardMs, foreign) {
    if (!pointer || pointer.downAt > now || now - pointer.downAt > 8000)
        return false;
    if (foreign)
        return clickCounts(state, pointer, now);
    const since = Math.max(state.openedAt + Math.min(state.guardMs, guardMs), state.armed ? state.armedAt : 0);
    return pointer.downAt >= since && (pointer.pointerType === "mouse" ? pointer.moved : pointer.pointerType === "touch" || pointer.pointerType === "pen");
}
