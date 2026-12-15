import { byId } from "../dom.js";
import { onLangChange, t } from "../i18n.js";
const modal = () => byId("guard-dialog", HTMLDialogElement);
const pane = () => byId("guard-pane", HTMLElement);
const pin = () => byId("guard-pin", HTMLButtonElement);
const title = () => byId("guard-title", HTMLElement);
const button = () => byId("guard-open", HTMLButtonElement);
const popped = () => modal().open;
export const pinned = () => !pane().hidden;
export const showing = () => popped() || pinned();
function sync() {
    pin().textContent = t(pinned() ? "guardExpand" : "guardPin");
    button().setAttribute("aria-controls", pinned() ? "guard-pane" : "guard-dialog");
    if (pinned())
        button().removeAttribute("aria-haspopup");
    else
        button().setAttribute("aria-haspopup", "dialog");
}
// Only one copy of the controls exists. Move it without reloading the project,
// resetting an unfinished comment or issuing another request to the reviewer.
function attach() {
    if (!popped())
        return;
    const scroll = modal().scrollTop;
    modal().close();
    pane().replaceChildren(...Array.from(modal().childNodes));
    pane().hidden = false;
    sync();
    pane().scrollTop = scroll;
    pin().focus({ preventScroll: true });
}
function detach(reopen) {
    if (!pinned())
        return;
    const scroll = pane().scrollTop;
    const active = document.activeElement;
    const focus = active instanceof HTMLElement && pane().contains(active) ? active : undefined;
    modal().replaceChildren(...Array.from(pane().childNodes));
    pane().hidden = true;
    sync();
    if (reopen) {
        modal().showModal();
        modal().scrollTop = scroll;
        (focus && focus !== pin() ? focus : title()).focus({ preventScroll: true });
    }
}
export function dismissPane() {
    if (pinned())
        detach(false);
    if (popped())
        modal().close();
}
export function initReviewPane(afterClose) {
    const desktop = window.matchMedia("(min-width: 1220px)");
    const resize = () => {
        if (!desktop.matches && pinned()) {
            // Resizing should never cover an editor the user is typing into.
            const reviewing = pane().contains(document.activeElement);
            detach(reviewing);
            if (!reviewing)
                afterClose();
        }
        pin().hidden = !desktop.matches;
    };
    const close = () => {
        if (pinned()) {
            detach(false);
            afterClose();
            button().focus({ preventScroll: true });
        }
        else
            modal().close();
    };
    sync();
    resize();
    onLangChange(sync);
    desktop.addEventListener("change", resize);
    pin().addEventListener("click", () => {
        if (pinned())
            detach(true);
        else if (desktop.matches)
            attach();
    });
    byId("guard-close", HTMLButtonElement).addEventListener("click", close);
    modal().addEventListener("close", () => { if (!showing())
        afterClose(); });
    pane().addEventListener("keydown", event => {
        if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k")
            return;
        event.stopPropagation();
        if (event.key === "Escape" && !event.defaultPrevented && !event.isComposing &&
            !(event.target instanceof HTMLSelectElement)) {
            event.preventDefault();
            close();
        }
    });
}
