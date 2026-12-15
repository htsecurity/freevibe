/**
 * The project page's header and the panel that stands in for the conversation when there is no live
 * session to show (web spec §5.3, §5.5, F14): a closed project ([Abrir proyecto]), a folder another
 * freevibe agent holds ([Reintentar] [Solo chat]), a refusal, an unknown pid, and a stored conversation
 * opened read-only.
 */
import { byId, el } from "../dom.js";
import { t } from "../i18n.js";
import { goToProject, openProject } from "./open.js";
import { revealText } from "./reveal.js";
/** Shows the panel with `lines` and `actions`; with no lines the panel is hidden. */
export function showPanel(lines, actions = [], tone = "info") {
    const panel = byId("proj-state", HTMLElement);
    panel.hidden = lines.length === 0;
    panel.dataset.tone = tone;
    const buttons = actions.map((action) => {
        const button = el("button", { type: "button", className: action.primary === true ? "btn btn-primary" : "btn", text: action.label });
        button.addEventListener("click", action.run);
        return button;
    });
    panel.replaceChildren(...lines.map((line) => el("p", { text: line })), ...(buttons.length > 0 ? [el("div", { className: "set-actions" }, buttons)] : []));
}
let headerListener = () => undefined;
/** Told when the project's name changes: the router shows it in the top bar and the tab's title (a2#9). */
export function onHeader(listener) {
    headerListener = listener;
}
export function setHeader(name, path) {
    // SC-9: invisible and bidi characters in a folder name or path are spelled as ⟨U+…⟩.
    byId("proj-h1", HTMLElement).textContent = revealText(name);
    byId("proj-path", HTMLElement).textContent = revealText(path);
    byId("proj-h1", HTMLElement).title = revealText(path);
    headerListener();
}
/** The parts of the page a live session uses: hidden while the panel stands in for it. */
export function setLive(live, readOnlyLog = false) {
    byId("proj-dock", HTMLElement).hidden = !live;
    byId("proj-log", HTMLElement).hidden = !live && !readOnlyLog;
    byId("proj-close", HTMLElement).hidden = !live;
    if (!live)
        byId("proj-loc", HTMLElement).hidden = true;
}
/** Opens `body` from the panel; a held folder or a refusal shows in the panel again. */
export async function openFromPanel(body, retry) {
    const outcome = await openProject(body);
    if (outcome.kind === "open") {
        if (!goToProject(outcome.pid))
            retry();
        return;
    }
    if (outcome.kind === "waiting")
        return showPanel([t("pickerWaiting")]);
    if (outcome.kind === "refused")
        return showPanel([outcome.text], [{ label: t("retry"), run: retry }], "error");
    showPanel([outcome.text], heldActions("pid" in body ? body.pid : "", retry), "warn");
}
export function heldActions(pid, retry) {
    return [
        { label: t("retry"), run: retry, primary: true },
        { label: t("chatOnlyButton"), run: () => void openFromPanel({ pid, chatOnly: true }, retry) },
    ];
}
