import { el, iconSpan } from "../dom.js";
import { lang } from "../i18n.js";
import { isNearBottom } from "../views/feedback.js";
/** A wider composer, extra queue row or window resize can push the last
 * response offscreen without the user scrolling. Follow it only if they
 * were at the end before the resize. Never focus or scroll a text input. */
export function followTranscript(viewport, column) {
    const button = el("button", { type: "button", id: "proj-latest", "aria-controls": viewport.id }, [iconSpan("chevron")]);
    button.hidden = true;
    const anchor = el("div", { className: "log-follow" }, [button]);
    viewport.after(anchor);
    let attached = true;
    let height = 0, width = 0;
    function refresh() {
        const label = lang() === "es" ? "Ir al último mensaje" : "Jump to latest message";
        if (button.title !== label) {
            button.title = label;
            button.setAttribute("aria-label", label);
        }
        button.hidden = attached || column.hidden || !column.childElementCount || viewport.clientHeight < 110;
    }
    function follow() {
        attached = true;
        viewport.scrollTop = viewport.scrollHeight;
        refresh();
    }
    button.addEventListener("click", () => {
        if (button.hidden)
            return;
        const wasFocused = document.activeElement === button;
        follow();
        if (wasFocused)
            viewport.focus({ preventScroll: true });
    });
    const scrolled = () => {
        if (!viewport.clientHeight)
            return;
        // Scroll events caused by layout may precede the resize callback.
        if (height === viewport.clientHeight && width === viewport.clientWidth)
            attached = isNearBottom(viewport);
        refresh();
    };
    viewport.addEventListener("scroll", scrolled, { passive: true });
    const resize = () => {
        if (!viewport.clientHeight)
            return;
        height = viewport.clientHeight;
        width = viewport.clientWidth;
        if (attached && column.childElementCount && !column.hidden)
            follow();
        else
            scrolled();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(viewport);
    observer.observe(column);
    return {
        follow,
        before() {
            if (height === viewport.clientHeight && width === viewport.clientWidth && height > 0)
                attached = isNearBottom(viewport);
            return attached;
        },
        after(stick) {
            if (stick)
                follow();
            else
                scrolled();
        },
    };
}
