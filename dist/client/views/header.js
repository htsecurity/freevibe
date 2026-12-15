/** The gateway line (sidebar and the small-screen pill), the version, and the notice above the composer. */
import { displayVersion } from "../doc-title.js";
import { byId, el } from "../dom.js";
import { formatDay } from "../format.js";
import { lang, onLangChange, refreshLocalText, setDesktopVersion, setProviderNames, t } from "../i18n.js";
import { noticeData, readyCount } from "../status-model.js";
import { onStatus, statusState } from "../status.js";
import { countdown, tick } from "./countdown.js";
import { renderSlice } from "./slice.js";
function renderHeader(state) {
    const status = state.status;
    const up = Boolean(status && state.gateway === "up");
    const data = {
        gateway: state.gateway,
        ready: up && status ? readyCount(status).ready : 0,
        total: up && status ? status.providers.length : 0,
        version: status?.version ?? "",
        verified: status?.catalogVerifiedAt ?? "",
        lang: lang(),
    };
    // Both status texts sit in live regions: only touch them when their words change, never on every poll.
    renderSlice("header", data, () => {
        byId("gw-dot", HTMLElement).dataset.state = data.gateway;
        byId("gw-pill-dot", HTMLElement).dataset.state = data.gateway;
        const text = data.gateway === "up" ? t("gwUp") : data.gateway === "down" ? t("gwDown") : t("gwConnecting");
        const gwText = byId("gw-text", HTMLElement);
        if (up)
            gwText.replaceChildren(el("strong", { text }), el("span", { text: t("readyCount", { n: data.ready, m: data.total }) }));
        else
            gwText.textContent = text;
        byId("gw-pill-text", HTMLElement).textContent = data.gateway === "up" ? t("gwPillUp") : data.gateway === "down" ? t("gwPillDown") : t("gwPillLoading");
        const count = byId("nav-prov-count", HTMLElement);
        if (up)
            count.replaceChildren(el("span", { "aria-hidden": "true", text: `${data.ready}/${data.total}` }), el("span", { className: "sr-only", text: `, ${t("readyCount", { n: data.ready, m: data.total })}` }));
        else
            count.replaceChildren();
        const release = displayVersion(data.version);
        const version = byId("version", HTMLElement);
        const about = byId("about-version", HTMLElement);
        version.textContent = release ? t("version", { v: release }) : "";
        about.textContent = release ? `FreeVibe ${release}` : "";
        version.title = about.title = data.version;
        setDesktopVersion(data.version);
        byId("verified", HTMLElement).textContent = data.verified ? t("verified", { d: formatDay(data.verified, lang()) }) : "";
    });
}
function fillNotice(box, title, body, data) {
    box.hidden = !data;
    if (!data)
        return;
    box.dataset.tone = data.tone;
    title.textContent = t(data.title);
    body.replaceChildren(data.until ? countdown(data.until, data.body) : t(data.body));
}
function renderNotice(state) {
    const data = noticeData(state.status, state.gateway, state.authFailed, state.fetchedAt);
    renderSlice("notice", { data, lang: lang() }, () => {
        fillNotice(byId("notice", HTMLElement), byId("notice-title", HTMLElement), byId("notice-body", HTMLElement), data);
        byId("notice-link", HTMLElement).hidden = !data?.link;
        fillNotice(byId("notice-prov", HTMLElement), byId("notice-prov-title", HTMLElement), byId("notice-prov-body", HTMLElement), data);
    });
}
function render(state) {
    const names = new Map((state.status?.providers ?? []).map((item) => [item.id, item.name]));
    setProviderNames((id) => names.get(id) ?? id);
    renderHeader(state);
    renderNotice(state);
    // "Respondido por …" lines keep the provider id; its name may only now be known.
    refreshLocalText();
    tick();
}
export function initHeader() {
    onStatus(render);
    onLangChange(() => render(statusState()));
    render(statusState());
}
