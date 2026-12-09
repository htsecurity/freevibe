/** Rutas, now Ajustes › Modelos (P106): each model name's providers in order, read-only. */
import { byId, el } from "../dom.js";
import { lang, localized, onLangChange, t } from "../i18n.js";
import { routeViews } from "../status-model.js";
import { onStatus, statusState } from "../status.js";
import { countdown, tick } from "./countdown.js";
import { renderSlice } from "./slice.js";
/** Routes with more unconfigured candidates than this fold them away so the list stays short. */
const FOLD_IDLE_HOPS = 2;
const HOP_KEYS = { next: "hopNext", ready: "hopReady", off: "hopNoKey", nolocal: "hopNoLocal" };
/** Which folded hop lists are open, so a status refresh doesn't close them. */
let openFolds = new Set();
function hopItem(hop) {
    const stateNode = hop.state === "resting" ? countdown(hop.until, "hopResting") : el("span", { text: t(HOP_KEYS[hop.state]) });
    const modelText = hop.model === "@local" ? hop.name : `${hop.name} / ${hop.model}`;
    return el("li", { className: "step", value: String(hop.n), dataset: { state: hop.state === "nolocal" ? "off" : hop.state } }, [
        el("span", { className: "step-num", "aria-hidden": "true", text: String(hop.n) }),
        el("span", { className: "step-text" }, [el("span", { className: "step-model", text: modelText }), el("span", { className: "step-state" }, [stateNode])]),
    ]);
}
function routeBlock(route) {
    const isIdle = (hop) => hop.state === "off" || hop.state === "nolocal";
    const idle = route.hops.filter(isIdle);
    const folded = idle.length > FOLD_IDLE_HOPS;
    const shown = folded ? route.hops.filter((hop) => !isIdle(hop)) : route.hops;
    const text = localized(route.description);
    return el("section", { className: "route" }, [
        el("h3", { text: route.alias }),
        text ? el("p", { text }) : null,
        shown.length ? el("ol", { className: "steps" }, shown.map(hopItem)) : el("p", { className: "empty-list", text: t("noneReady") }),
        folded
            ? el("details", { className: "idle-hops", open: openFolds.has(route.alias), dataset: { alias: route.alias } }, [
                el("summary", { text: t("idleHops", { n: idle.length }) }),
                el("ol", { className: "steps" }, idle.map(hopItem)),
            ])
            : null,
    ]);
}
function render(state) {
    if (!state.status)
        return;
    const views = routeViews(state.status, state.fetchedAt);
    renderSlice("routes", { views, lang: lang() }, () => {
        byId("routes", HTMLElement).replaceChildren(...(views.length ? views.map(routeBlock) : [el("p", { className: "empty-list", text: t("noRoutes") })]));
        tick();
    });
}
export function initRoutes() {
    byId("routes", HTMLElement).addEventListener("toggle", (event) => {
        const details = event.target;
        if (!(details instanceof HTMLDetailsElement) || !details.dataset.alias)
            return;
        const alias = details.dataset.alias;
        openFolds = details.open ? new Set([...openFolds, alias]) : new Set([...openFolds].filter((item) => item !== alias));
    }, true);
    onStatus(render);
    onLangChange(() => render(statusState()));
}
