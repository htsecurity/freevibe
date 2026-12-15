/**
 * Focus can be restored by a redraw, a new tab or an editor losing focus. In particular,
 * it is not evidence that a trailing Enter from the editor was meant for a new prompt.
 * Track only the browser's focus transfer during Tab, once per document. No card references
 * or typed text are kept after the transfer. Screen-reader clicks have their own guard.
 */
const watching = new WeakSet();
const tabTargets = new WeakSet();
export function watchCardFocus(doc) {
    if (watching.has(doc))
        return;
    watching.add(doc);
    let tab;
    doc.addEventListener("keydown", (event) => {
        tab = undefined;
        if (!event.isTrusted || event.key !== "Tab" || event.isComposing || event.altKey || event.metaKey || event.ctrlKey)
            return;
        tab = event;
        setTimeout(() => { if (tab === event)
            tab = undefined; }, 0);
    }, true);
    doc.addEventListener("focusin", (event) => {
        if (tab && !tab.defaultPrevented && event.isTrusted && event.target instanceof HTMLButtonElement && event.target.matches(".pcard-opt")) {
            tabTargets.add(event.target);
        }
        tab = undefined;
    }, true);
    doc.addEventListener("focusout", (event) => {
        if (event.target)
            tabTargets.delete(event.target);
    }, true);
}
export function inheritedActivation(event, armed) {
    return !armed && (event.key === " " || event.key === "Enter") &&
        event.target instanceof HTMLButtonElement && event.target.matches(".pcard-opt") &&
        (!event.isTrusted || event.isComposing || !tabTargets.has(event.target));
}
