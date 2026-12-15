import { el, iconSpan } from "../dom.js";
import { lang, t } from "../i18n.js";
import { copyInfo, copyTitle, projectStatus, delivery, deliveryText } from "./parallel-data.js";
import { glyph, shortModel, stateLamp, clockMark } from "./thread-identity.js";
import { sessionMatches } from "./side-sessions.js";
import { promptLine } from "./side-sessions-model.js";
import { states, owner } from "./work-model.js";
export function parallelRows(items, selected) {
    const groups = new Map();
    const es = lang() === "es";
    for (const p of items) {
        const c = copyInfo(p.pid);
        if (c)
            groups.set(c.group, [...(groups.get(c.group) ?? []), p]);
    }
    const output = [];
    for (const [key, projects] of groups) {
        const slots = projects.sort((a, b) => (copyInfo(a.pid)?.index ?? 0) - (copyInfo(b.pid)?.index ?? 0));
        const list = slots.flatMap(p => {
            const meta = copyInfo(p.pid);
            if (!meta)
                return [];
            const session = sessionMatches(p.pid).find(item => item.id === p.currentSession);
            const what = promptLine(session?.firstPrompt ?? "");
            const data = p.activity ?? session?.activity;
            const status = projectStatus(p);
            const report = delivery(p.pid, p);
            const checking = p.checkingAccount && status === "quiet";
            const step = checking ? (es ? "Comprobando cuenta…" : "Checking account…") : status === "waiting" ? (es ? "Tu permiso" : "Permission") : status === "quiet" ? (p.live === "parked" ? t("projParked") : report ? deliveryText(report, es) : es ? "Abrir" : "Open") : states[status][es ? 0 : 1];
            const active = checking || report?.state === "sending" ? "sending" : status;
            const model = data ? shortModel(data) : report?.pick.name;
            const who = data?.owner ?? report?.pick.who;
            const showModelInTitle = checking && !!model && !what;
            const title = copyTitle(meta.index, es) + (what ? " · " + what : showModelInTitle ? " · " + model : "");
            const info = [title, who && owner[who], model, step].filter(Boolean).join(" · ");
            const link = el("a", { className: "side-session parallel-row", href: "#/p/" + p.pid, "aria-current": selected === p.pid ? "true" : null,
                title: info, "aria-description": info, dataset: { key: "pc:" + p.pid, pid: p.pid, state: active } }, [
                stateLamp(active, step), glyph(who),
                el("span", { className: "side-session-title", text: title }),
                el("span", { className: "thread-model", text: model && !showModelInTitle ? model + " · " + step : step }),
                el("span", { className: "side-session-when", dataset: { when: String(data?.at ?? meta.createdAt) }, text: clockMark(data?.at ?? meta.createdAt, es) }),
            ]);
            return el("li", {}, [link]);
        });
        output.push(el("div", { className: "side-lanes", dataset: { group: key } }, [
            el("span", { className: "side-lanes-heading" }, [iconSpan("parallel"), t("parallelOpen")]),
            el("ul", { className: "side-sessions" }, list),
        ]));
    }
    return output;
}
