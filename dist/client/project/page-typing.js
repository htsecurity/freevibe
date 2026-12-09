const TEXT_INPUT_TYPES = new Set(["text", "search", "url", "email", "tel", "password", ""]);
/** Fields whose text is not a message the user is writing. */
const NOT_TYPING = '[data-page="entrar"]';
/** Elements that use ↑↓ themselves. */
const ARROW_CONTROLS = "select, input, [contenteditable], [role=listbox], [role=option], [role=combobox][aria-expanded=true], [role=slider], [role=menu], [role=menuitem], [role=radio], [role=radiogroup], [role=tab], [role=tablist], [role=tree], [role=grid]";
function isTextField(target) {
    if (target instanceof HTMLTextAreaElement)
        return true;
    return target instanceof HTMLInputElement && TEXT_INPUT_TYPES.has(target.type);
}
/** A text field with an open suggestion list (the `@` files) leaves ↑↓ to that list. */
const listOpen = (field) => field.getAttribute("aria-expanded") === "true";
/** A typing source over the whole page; text inside `excluded` (the hub card region) does not count. */
export function pageTypingSource(excluded) {
    let typedAt;
    const outside = (target) => target instanceof Node && !excluded.contains(target);
    const typing = (target) => isTextField(target) && outside(target) && target.closest(NOT_TYPING) === null;
    document.addEventListener("input", (event) => {
        if (typing(event.target))
            typedAt = performance.now();
    }, true);
    return {
        composerText: () => {
            const active = document.activeElement;
            return typing(active) ? active.value : "";
        },
        lastTypedAt: () => typedAt,
        noteTyped: () => {
            typedAt = performance.now();
        },
        composer: () => undefined,
        arrowsFrom: (target) => {
            if (isTextField(target))
                return outside(target) && !listOpen(target);
            if (!(target instanceof Element))
                return true;
            return outside(target) && target.closest(ARROW_CONTROLS) === null;
        },
    };
}
