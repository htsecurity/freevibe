/**
 * The one composer, docked in Chat rápido or Comparar (P102, P103): Enter sends, Shift+Enter is a new
 * line, Send turns into Stop while an answer runs. Ported from the dashboard.
 */
import { byId, closestFrom, setIcon } from "../dom.js";
import { isMessageKey } from "../i18n-strings.js";
import { t } from "../i18n.js";
import { sendChat } from "./chat.js";
import { comparePicks, sendCompare, showPickTwo } from "./compare-panes.js";
import { setPickersDisabled } from "./models.js";
import { renderRecents } from "./recents.js";
import { isRunning, onRunChange, runningSince, stopAll } from "./run.js";
/** The second click of a double-click on Send would land on Stop and abort the answer at once. */
const STOP_GUARD_MS = 400;
let mode = "chat";
const prompt = () => byId("prompt", HTMLTextAreaElement);
export function focusComposer() {
    prompt().focus();
}
export function autoGrow() {
    const input = prompt();
    input.style.height = "auto";
    // Empty, scrollHeight would measure the placeholder; keep the CSS height so the first send doesn't change it.
    input.style.height = input.value ? `${input.scrollHeight}px` : "";
}
/** Moves the composer into the page that sends prompts. */
export function dockComposer(next) {
    mode = next;
    const composer = byId("composer", HTMLElement);
    if (next === "compare")
        byId("dock-compare", HTMLElement).append(composer);
    else
        byId("dock-chat", HTMLElement).prepend(composer);
}
async function send() {
    const input = prompt();
    const text = input.value.trim();
    if (!text || isRunning())
        return;
    // Check the picks before clearing, so a compare that cannot run keeps what the user typed.
    if (mode === "compare" && comparePicks().length < 2) {
        showPickTwo();
        return;
    }
    input.value = "";
    autoGrow();
    if (mode === "compare")
        await sendCompare(text);
    else
        await sendChat(text, renderRecents);
    input.focus();
}
function setRunning(running) {
    const button = byId("send", HTMLButtonElement);
    button.dataset.state = running ? "stop" : "send";
    button.dataset.i18nAria = running ? "stop" : "send";
    button.setAttribute("aria-label", t(running ? "stop" : "send"));
    setIcon(button.querySelector(".ic"), running ? "stop" : "up");
    setPickersDisabled(running);
}
export function initComposer() {
    byId("send", HTMLButtonElement).addEventListener("click", () => {
        if (!isRunning()) {
            void send();
            return;
        }
        if (performance.now() - runningSince() < STOP_GUARD_MS)
            return;
        stopAll();
    });
    prompt().addEventListener("input", autoGrow);
    prompt().addEventListener("keydown", (event) => {
        // Enter sends (Cmd/Ctrl + Enter too); Shift + Enter keeps the newline; IME composition is left alone.
        if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
            event.preventDefault();
            void send();
        }
    });
    byId("chips", HTMLElement).addEventListener("click", (event) => {
        const key = closestFrom(event.target, "[data-example]")?.dataset.example;
        if (key === undefined || !isMessageKey(key))
            return;
        prompt().value = t(key);
        autoGrow();
        focusComposer();
    });
    onRunChange(setRunning);
}
