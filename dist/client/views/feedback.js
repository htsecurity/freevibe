/** Shared pieces of answers: the waiting dots and the error note (server detail behind "Detalles"). */
import { el } from "../dom.js";
import { setLocalText, t } from "../i18n.js";
export function localNode(tag, className, parts) {
    const node = el(tag, className ? { className } : null);
    setLocalText(node, parts);
    return node;
}
export function errorNode(error) {
    if (error.stopped)
        return localNode("p", "stopped", error.parts);
    const children = [localNode("p", null, error.parts)];
    if (error.detail) {
        children.push(el("details", { className: "err-more" }, [
            el("summary", { dataset: { i18n: "errDetails" }, text: t("errDetails") }),
            el("p", { className: "detail", text: error.detail }),
        ]));
    }
    return el("div", { className: "err", role: "alert" }, children);
}
export function thinkingNode() {
    return el("span", { className: "thinking", role: "img", dataset: { i18nAria: "waiting" }, "aria-label": t("waiting") }, [el("i"), el("i"), el("i")]);
}
const NEAR_BOTTOM_PX = 80;
export function isNearBottom(scroller) {
    return scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < NEAR_BOTTOM_PX;
}
/** Re-renders streamed text at most once per animation frame. */
export function frameRenderer(render, scroller) {
    let text = "";
    let frame = 0;
    // Renders now and cancels any queued frame, so a note appended after the final flush survives.
    const flush = () => {
        if (frame)
            window.cancelAnimationFrame(frame);
        frame = 0;
        const nearBottom = scroller ? isNearBottom(scroller) : false;
        render(text);
        if (scroller && nearBottom)
            scroller.scrollTop = scroller.scrollHeight;
    };
    return {
        push(delta) {
            text += delta;
            if (!frame)
                frame = window.requestAnimationFrame(flush);
        },
        flush,
        get text() {
            return text;
        },
    };
}
