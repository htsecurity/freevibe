import { hasAppSession, onSessionLost, planePost } from "./api.js";
import { byId } from "./dom.js";
let used = false;
let settled = false;
let started = false;
let generation = 0;
export function initInvitation() {
    const banner = byId("star-invite", HTMLElement);
    const mark = (event) => {
        if (event.isTrusted && hasAppSession() && document.visibilityState === "visible")
            used = true;
    };
    document.addEventListener("click", mark, true);
    document.addEventListener("keydown", mark, true);
    byId("star-dismiss", HTMLButtonElement).addEventListener("click", () => {
        banner.hidden = true;
        byId("main", HTMLElement).focus({ preventScroll: true });
    });
    onSessionLost(() => { generation++; used = false; banner.hidden = true; });
}
/** The one-time banner gets out of the way as soon as the user begins a task. */
export function retireInvitation() {
    if (started)
        generation++;
    byId("star-invite", HTMLElement).hidden = true;
}
/** Don't show anything on a route load, an error, a script opening the local API, or an offline demo.
 * The only request is to this user's authenticated local server. No impression or click is reported. */
export function inviteAfterUse() {
    if (settled || started || !used || !hasAppSession() || document.visibilityState !== "visible" || document.querySelector("dialog[open]"))
        return;
    const epoch = generation;
    started = true;
    void planePost("/app/api/star-prompt", {}, v => typeof v === "object" && v !== null && "show" in v && typeof v.show === "boolean" ? v.show : undefined)
        .then(r => {
        started = false;
        if (!r.ok)
            return;
        settled = true;
        if (r.data && generation === epoch && hasAppSession()) {
            byId("star-link", HTMLAnchorElement).href = "https://github.com/htsecurity/freevibe";
            byId("star-invite", HTMLElement).hidden = false;
        }
    }).catch(() => { started = false; });
}
