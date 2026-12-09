/** The shell around every page: the small-screen drawer, Esc, the language buttons. */
import { byId, closestFrom } from "../dom.js";
import { setLang } from "../i18n.js";
import { closeModelPicker } from "../project/model-picker.js";
import { closeModelMenu } from "./models.js";
import { isRunning, stopAll } from "./run.js";
const DESKTOP_QUERY = "(min-width: 900px)";
const app = () => byId("app", HTMLElement);
function drawerOpen() {
    return app().dataset.drawer === "open";
}
function openDrawer() {
    app().dataset.drawer = "open";
    byId("scrim", HTMLElement).hidden = false;
    byId("main", HTMLElement).inert = true;
    byId("menu", HTMLElement).setAttribute("aria-expanded", "true");
    (document.querySelector('.nav a[aria-current="page"]') ?? byId("new-chat", HTMLElement)).focus();
}
export function closeDrawer(restoreFocus) {
    if (!drawerOpen())
        return;
    delete app().dataset.drawer;
    byId("scrim", HTMLElement).hidden = true;
    byId("main", HTMLElement).inert = false;
    byId("menu", HTMLElement).setAttribute("aria-expanded", "false");
    if (restoreFocus)
        byId("menu", HTMLElement).focus();
}
function onEscape(event) {
    if (event.key !== "Escape")
        return;
    // A modal picker closes before anything else: Esc never stops a turn while it is open (S7-R1-06).
    if (closeModelPicker(true) || closeModelMenu(true))
        event.preventDefault();
    else if (drawerOpen()) {
        closeDrawer(true);
        event.preventDefault();
    }
    else if (isRunning()) {
        // "Esc to stop" works wherever focus is, not only in the composer.
        stopAll();
        event.preventDefault();
    }
}
export function initShell() {
    byId("menu", HTMLElement).addEventListener("click", openDrawer);
    byId("scrim", HTMLElement).addEventListener("click", () => closeDrawer(true));
    const desktop = window.matchMedia(DESKTOP_QUERY);
    desktop.addEventListener("change", () => {
        if (desktop.matches)
            closeDrawer(false);
    });
    document.addEventListener("keydown", onEscape);
    document.addEventListener("click", (event) => {
        const button = closestFrom(event.target, "[data-lang]");
        if (button)
            setLang(button.dataset.lang);
    });
}
