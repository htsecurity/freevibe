import { el, iconSpan } from "../dom.js";
import { modelTitle, owner } from "./work-model.js";
import { relativeWhen } from "./side-sessions-model.js";
const symbols = { freevibe: "fvGlyph", claude: "rays", codex: "promptGlyph", grok: "grokGlyph", agy: "geminiGlyph", opencode: "opencodeGlyph", muse: "museGlyph" };
export function glyph(who) {
    const mark = iconSpan(who ? symbols[who] : "chat");
    mark.classList.add("thread-glyph");
    mark.dataset.owner = who ?? "unknown";
    mark.setAttribute("aria-hidden", "true");
    if (who)
        mark.title = owner[who];
    return mark;
}
export function stateLamp(status, description) {
    const shape = status === "done" ? iconSpan("check") : status === "cancelled" ? iconSpan("stop") : status === "error" ? iconSpan("close") :
        status === "waiting" || status === "denied" ? "!" : null;
    return el("span", { className: "thread-state", "aria-hidden": "true", title: description, dataset: { status: status ?? "quiet" } }, [shape]);
}
export function shortModel(info) {
    if (!info.model)
        return owner[info.owner].replace(" Code", "").replace(" Build", "");
    const label = modelTitle(info).replace(/^Claude /u, "").replace(/^Gemini /u, "").replace(/(\d) (Terra|Astra|Neon)$/iu, "$1");
    if (label === owner[info.owner] && /^[a-z][a-z0-9._-]{0,28}$/iu.test(info.model))
        return info.model;
    return label;
}
export function clockMark(at, es) {
    const when = relativeWhen(at, Date.now());
    if (when.kind === "now")
        return es ? "ahora" : "now";
    if (when.kind === "date")
        return new Date(when.at).toLocaleDateString(es ? "es-ES" : "en-GB", { day: "numeric", month: "short" });
    return String(when.value) + (when.unit === "minute" ? "m" : when.unit === "hour" ? "h" : "d");
}
