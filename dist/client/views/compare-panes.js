/** Comparar (P103): one prompt to two or three models side by side. Ported from the dashboard. */
import { announce, byId, el } from "../dom.js";
import { clearLocalText, onLangChange, part, setLocalText, t } from "../i18n.js";
import { renderRich } from "../md.js";
import { friendlyError } from "../sse.js";
import { streamChat } from "../gateway.js";
import { errorNode, frameRenderer, localNode, thinkingNode } from "./feedback.js";
import { beginRun, endRun, runController } from "./run.js";
const MAX_COMPARE = 3;
const panes = () => byId("panes", HTMLElement);
export function comparePicks() {
    const values = ["cmp-0", "cmp-1", "cmp-2"].map((id) => byId(id, HTMLSelectElement).value).filter(Boolean);
    return [...new Set(values)].slice(0, MAX_COMPARE);
}
export function idlePanes() {
    const picks = comparePicks();
    panes().style.setProperty("--pane-count", String(Math.max(2, picks.length)));
    panes().replaceChildren(...picks.map((model) => el("article", { className: "pane", dataset: { idle: "1" } }, [
        el("div", { className: "pane-head" }, [el("span", { className: "name", text: model })]),
        el("div", { className: "pane-body" }, [el("p", { className: "empty-pane", text: t("comparePlaceholder") })]),
    ])));
}
/** Keeps the idle panes in step with the picks, but never wipes answers already shown unless `force`. */
export function refreshIdlePanes(force = false) {
    if (force || !panes().querySelector(".pane:not([data-idle])"))
        idlePanes();
}
async function runPane(model, prompt, pane) {
    const head = pane.querySelector(".pane-head");
    const body = pane.querySelector(".pane-body");
    if (!head || !body)
        return;
    const meta = localNode("span", "meta", [part("waiting")]);
    head.replaceChildren(el("span", { className: "name", text: model }), meta);
    const rich = el("div", { className: "rich" }, [thinkingNode()]);
    body.replaceChildren(rich);
    const controller = runController();
    const renderer = frameRenderer((text) => renderRich(rich, text), body);
    const started = performance.now();
    let firstAt = 0;
    // Meta parts are kept as I18N keys and raw values, so a language switch re-renders them.
    let who = null;
    const metaParts = (extra) => [...(who ? [who] : []), ...extra];
    try {
        await streamChat({
            model,
            messages: [{ role: "user", content: prompt }],
            signal: controller.signal,
            onMeta: (value) => {
                who = part("answeredBy", { p: { provider: value.provider }, m: value.model });
                setLocalText(meta, metaParts([]));
            },
            onDelta: (delta) => {
                if (!firstAt) {
                    firstAt = performance.now();
                    setLocalText(meta, metaParts([part("firstToken", { t: { elapsedMs: firstAt - started } })]));
                }
                renderer.push(delta);
            },
        });
        renderer.flush();
        const extra = [];
        if (firstAt)
            extra.push(part("firstToken", { t: { elapsedMs: firstAt - started } }));
        extra.push(part("total", { t: { elapsedMs: performance.now() - started } }));
        setLocalText(meta, metaParts(extra));
    }
    catch (error) {
        renderer.flush();
        const info = friendlyError(error);
        if (renderer.text)
            rich.append(errorNode(info));
        else
            rich.replaceChildren(errorNode(info));
        if (!who)
            clearLocalText(meta);
    }
}
export function showPickTwo() {
    announce("pg-status", t("pickTwo"));
    panes().replaceChildren(el("div", { className: "err", role: "alert" }, [el("p", { dataset: { i18n: "pickTwo" }, text: t("pickTwo") })]));
}
export async function sendCompare(prompt) {
    const picks = comparePicks();
    if (picks.length < 2) {
        showPickTwo();
        return;
    }
    idlePanes();
    const list = [...panes().children].filter((node) => node instanceof HTMLElement);
    for (const pane of list)
        delete pane.dataset.idle;
    beginRun();
    try {
        await Promise.all(picks.map((model, index) => {
            const pane = list[index];
            return pane ? runPane(model, prompt, pane) : Promise.resolve();
        }));
    }
    finally {
        endRun();
    }
}
export function initCompare() {
    onLangChange(() => {
        for (const pane of panes().querySelectorAll(".pane[data-idle] .empty-pane"))
            pane.textContent = t("comparePlaceholder");
    });
}
