/** The sidebar's recent chats (P102, P107): open, delete, start a new one, and follow other tabs. */
import { announce, byId, closestFrom, el, iconSpan } from "../dom.js";
import { CHATS_KEY } from "../chat-store.js";
import { onLangChange, t } from "../i18n.js";
import { hideSaveNote, openChat, readChats, saveFailed, setOpenChat, storeChats } from "./chats.js";
import { renderConversation } from "./chat.js";
import { setModel } from "./models.js";
import { isRunning, onRunChange } from "./run.js";
const recents = () => byId("recents", HTMLElement);
let goToChat = () => undefined;
export function renderRecents() {
    const chats = readChats();
    const running = isRunning();
    const current = openChat().id;
    recents().replaceChildren(...chats.map((chat) => {
        const active = chat.id === current;
        return el("li", { className: "recent", dataset: { id: chat.id, active: String(active) } }, [
            el("button", { type: "button", className: "recent-open", "aria-current": active ? "true" : null, title: chat.title, disabled: running, text: chat.title }),
            el("button", { type: "button", className: "icon-btn recent-del", "aria-label": t("deleteChat", { title: chat.title }), disabled: running }, [iconSpan("close")]),
        ]);
    }));
    // The hint says chats are kept here, which is untrue while saving fails.
    byId("recents-empty", HTMLElement).hidden = chats.length > 0 || saveFailed();
}
export function startNewChat() {
    if (isRunning())
        return;
    setOpenChat({ id: null, savedAt: 0, messages: [] });
    hideSaveNote();
    renderConversation();
    renderRecents();
    goToChat();
}
function openSaved(id) {
    if (isRunning())
        return;
    const chat = readChats().find((item) => item.id === id);
    if (!chat) {
        renderRecents();
        return;
    }
    setOpenChat({ id: chat.id, savedAt: chat.updatedAt, messages: chat.messages });
    hideSaveNote();
    if (chat.model)
        setModel(chat.model);
    renderConversation();
    renderRecents();
    goToChat();
}
function deleteChat(id) {
    if (isRunning())
        return;
    const index = [...recents().children].findIndex((row) => row instanceof HTMLElement && row.dataset.id === id);
    storeChats(readChats().filter((chat) => chat.id !== id), null);
    if (id === openChat().id) {
        setOpenChat({ id: null, savedAt: 0, messages: [] });
        renderConversation();
    }
    renderRecents();
    announce("copy-status", t("chatDeleted"));
    const remaining = [...recents().querySelectorAll(".recent-open")];
    (remaining[Math.min(Math.max(index, 0), remaining.length - 1)] ?? byId("new-chat", HTMLElement)).focus();
}
/** Follows changes another tab made to the open chat: newer turns are shown, a deleted chat is closed. */
function syncOpenChat() {
    const current = openChat();
    if (!current.id)
        return;
    const stored = readChats().find((chat) => chat.id === current.id);
    if (!stored) {
        if (!current.savedAt)
            return;
        setOpenChat({ id: null, savedAt: 0, messages: [] });
        renderConversation();
        return;
    }
    if (stored.updatedAt <= current.savedAt)
        return;
    setOpenChat({ id: stored.id, savedAt: stored.updatedAt, messages: stored.messages });
    renderConversation();
}
export function initRecents(showChat) {
    goToChat = showChat;
    recents().addEventListener("click", (event) => {
        const row = closestFrom(event.target, ".recent");
        if (!row)
            return;
        if (closestFrom(event.target, ".recent-del"))
            deleteChat(row.dataset.id ?? "");
        else if (closestFrom(event.target, ".recent-open"))
            openSaved(row.dataset.id ?? "");
    });
    byId("new-chat", HTMLButtonElement).addEventListener("click", startNewChat);
    // Another tab saved or deleted chats: keep this tab's sidebar and open chat in step.
    window.addEventListener("storage", (event) => {
        if (event.key !== CHATS_KEY && event.key !== null)
            return;
        if (!isRunning())
            syncOpenChat();
        renderRecents();
    });
    onRunChange((running) => {
        byId("new-chat", HTMLButtonElement).disabled = running;
        for (const button of recents().querySelectorAll("button"))
            button.disabled = running;
    });
    onLangChange(renderRecents);
    renderRecents();
}
