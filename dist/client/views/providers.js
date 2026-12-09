/** Proveedores (P105), read-only in this slice: state, requests today, rests, and how to add a key. */
import { byId, el } from "../dom.js";
import { lang, localized, onLangChange, t } from "../i18n.js";
import { providerRows, readyCount } from "../status-model.js";
import { onStatus, statusState } from "../status.js";
import { countdown, tick } from "./countdown.js";
import { renderSlice } from "./slice.js";
import { adminActions, adminOrder, adminRow, initProvidersAdmin } from "./providers-admin.js";
const STATE_KEYS = { ready: "stReady", nokey: "stNoKey", off: "stOff", setting: "stSetting" };
function badge(item) {
    if (item.state === "resting")
        return el("span", { className: "status", dataset: { state: "resting" } }, [countdown(item.providerUntil, "stResting")]);
    return el("span", { className: "status", dataset: { state: item.state } }, [t(STATE_KEYS[item.state])]);
}
function keyHelp(item) {
    const command = `freevibe keys add ${item.id}`;
    return el("div", { className: "prov-key" }, [
        el("a", { href: item.signupUrl, target: "_blank", rel: "noopener noreferrer" }, [t("getKey"), el("span", { className: "sr-only", text: ` ${t("opensNewTab")}` })]),
        el("span", { className: "snippet" }, [
            t("thenRun"),
            // The command and its copy button stay together on one line.
            el("span", { className: "cmd-pill" }, [
                el("code", { text: command }),
                el("button", { type: "button", className: "btn btn-ghost", dataset: { copyText: command, i18n: "copy" }, text: t("copy") }),
            ]),
        ]),
    ]);
}
function providerRow(item) {
    const needsKey = item.state === "nokey" || item.state === "setting";
    const requests = item.requests === 1 ? t("requestToday") : t("requestsToday", { n: item.requests });
    const summary = localized(item.summary);
    return el("li", { className: "row prov", dataset: { state: item.state, provider: item.id } }, [
        el("div", { className: "prov-main" }, [
            el("div", { className: "prov-head" }, [
                el("h2", { className: "prov-name", text: item.name }),
                el("span", { className: "tag", text: item.kind === "local" ? t("kindLocal") : t("kindCloud") }),
                adminRow(item.id)?.recommended === true ? el("span", { className: "tag", dataset: { tag: "recommended" }, text: t("provRecommended") }) : null,
                badge(item),
                el("span", { className: "prov-req", text: requests }),
            ]),
            summary ? el("p", { className: "prov-desc", text: summary }) : null,
            item.models.length ? el("ul", { className: "benches" }, item.models.map((bench) => el("li", null, [countdown(bench.until, "modelResting", bench.model)]))) : null,
            // S8: with the admin rows the Conectar button replaces the terminal hint.
            needsKey && item.kind === "cloud" && item.signupUrl && adminRow(item.id) === undefined ? keyHelp(item) : null,
            item.state === "off" ? el("p", { className: "prov-desc", text: t("offHint") }) : null,
            item.keyless ? el("p", { className: "prov-desc", text: t("keylessHint") }) : null,
            adminActions(item.id),
        ]),
    ]);
}
/** With the admin rows, the server's order (recommended first, §9.1); a row it does not list keeps its place at the end. */
function ordered(rows) {
    const order = adminOrder();
    if (order.length === 0)
        return rows;
    const place = (id) => {
        const index = order.indexOf(id);
        return index === -1 ? order.length : index;
    };
    return [...rows].sort((a, b) => place(a.id) - place(b.id));
}
function render(state) {
    if (!state.status)
        return;
    const rows = ordered(providerRows(state.status, state.fetchedAt));
    const count = readyCount(state.status);
    byId("prov-count", HTMLElement).textContent = t("readyCount", { n: count.ready, m: count.total });
    renderSlice("providers", { rows, lang: lang(), admin: rows.map((item) => adminRow(item.id)) }, () => {
        const list = byId("providers", HTMLElement);
        list.replaceChildren(...(rows.length ? rows.map(providerRow) : [el("li", { className: "empty-list", text: t("noProvidersList") })]));
        tick();
    });
}
export function initProviders() {
    initProvidersAdmin(() => render(statusState()));
    onStatus(render);
    onLangChange(() => render(statusState()));
}
