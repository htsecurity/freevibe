/**
 * The one composer, docked in Chat rápido or Comparar (P102, P103): Enter sends, Shift+Enter is a new
 * line, Send turns into Stop while an answer runs. Ported from the dashboard.
 */
import { byId, closestFrom, setIcon } from "../dom.js";
import { isMessageKey } from "../i18n-strings.js";
import { t } from "../i18n.js";
import { sendChat } from "./chat.js";
import { comparePicks, sendCompare, showPickTwo } from "./compare-panes.js";
import { setPickersDisabled, currentModel, canAttach, onModelChange } from "./models.js";
import { initAttachments } from "../project/chat-attachments.js";
import { openChat, onChatChange } from "./chats.js";
import { onSessionLost } from "../api.js";
import { renderRecents } from "./recents.js";
import { isRunning, onRunChange, runningSince, stopAll } from "./run.js";
/** The second click of a double-click on Send would land on Stop and abort the answer at once. */
const STOP_GUARD_MS = 400;
let mode = "chat";
const prompt = () => byId("prompt", HTMLTextAreaElement);
let material;
const scratch = new Map();
const keyOf = (id) => id ? "chat:" + id : "new";
let bound = "";
function syncDraft(previous, assigned = false) {
    if (!material)
        return;
    const chat = openChat();
    const next = mode === "compare" ? "compare" : keyOf(chat.id);
    const old = assigned && previous !== undefined ? keyOf(previous) : undefined;
    const input = prompt();
    if (bound !== next) {
        if (old !== bound) {
            if (bound) {
                if (input.value)
                    scratch.set(bound, input.value);
                else
                    scratch.delete(bound);
            }
            input.value = scratch.get(next) ?? "";
            autoGrow();
        }
        bound = next;
    }
    const model = currentModel();
    const view = { items: chat.messages.map((item, i) => ({
            id: String(i), kind: item.role === "user" ? "user" : "assistant", text: item.content,
        })) };
    material.bind(mode === "chat" ? next : "", { who: "freevibe", compatible: canAttach(model), model, setup: !model }, view, old);
}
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
    syncDraft();
}
async function send() {
    const input = prompt();
    const text = input.value.trim();
    if (isRunning() || !text && (mode !== "chat" || !material?.hasContent()))
        return;
    // Check the picks before clearing, so a compare that cannot run keeps what the user typed.
    if (mode === "compare" && comparePicks().length < 2) {
        showPickTwo();
        return;
    }
    const rich = mode === "chat" ? material?.prepare(text, false) : undefined;
    if (rich === false)
        return;
    input.value = "";
    autoGrow();
    if (mode === "compare")
        await sendCompare(text);
    else {
        // sendChat assigns an id synchronously if this is the first message.
        const response = sendChat(rich?.text ?? text, renderRecents, rich?.fields);
        const target = keyOf(openChat().id);
        const ok = await response;
        rich?.settle(ok, target);
        if (!ok && rich && text) {
            if (bound === target) {
                input.value = [text, input.value].filter(Boolean).join("\n");
                autoGrow();
            }
            else
                scratch.set(target, [text, scratch.get(target)].filter(Boolean).join("\n"));
        }
    }
    if (input.closest("[data-page]:not([hidden])") && document.activeElement === byId("send", HTMLButtonElement))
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
    material = initAttachments(prompt(), autoGrow, isRunning, true);
    onModelChange(() => syncDraft());
    onChatChange(syncDraft);
    onSessionLost(() => { scratch.clear(); bound = ""; prompt().value = ""; });
    syncDraft();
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
