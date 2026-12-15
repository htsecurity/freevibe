import { messageContent, quoteButton } from "../project/message-tools.js";
import { inviteAfterUse } from "../star.js";
import { announce, byId, el, iconSpan } from "../dom.js";
import { apiHistory } from "../chat-store.js";
import { streamChat } from "../gateway.js";
import { part, partsText, setLocalText, t } from "../i18n.js";
import { renderRich } from "../md.js";
import { friendlyError } from "../sse.js";
import { appendMessage, hideSaveNote, openChat, saveOpenChat } from "./chats.js";
import { copyWithIcon } from "./clipboard.js";
import { errorNode, frameRenderer, isNearBottom, thinkingNode } from "./feedback.js";
import { currentModel } from "./models.js";
import { beginRun, endRun, runController } from "./run.js";
const log = () => byId("log", HTMLElement);
function setChatEmpty(empty) {
    const page = byId("page-chat", HTMLElement);
    if (empty)
        page.dataset.empty = "true";
    else
        delete page.dataset.empty;
}
function byLine(by) {
    const node = el("span", { className: "by" });
    setLocalText(node, [part("answeredBy", { p: { provider: by.provider }, m: by.model })]);
    return node;
}
function copyAnswerButton(getText) {
    const button = el("button", { type: "button", className: "icon-btn", dataset: { i18nAria: "copyAnswer" }, "aria-label": t("copyAnswer") }, [iconSpan("copy")]);
    button.addEventListener("click", () => void copyWithIcon(button, getText()));
    return button;
}
function fillFoot(foot, by, getText) {
    // replaceChildren turns null into the text "null", so pass only real nodes.
    foot.replaceChildren(...(by ? [byLine(by)] : []), quoteButton(), copyAnswerButton(getText));
}
function userMessageNode(body, n, k) {
    const { text, receipt } = messageContent(body, n, k);
    return el("div", { className: "msg msg-user" }, [
        // Only the word is translated (and re-translated on a language switch); the separator stays.
        el("div", { className: "bubble" }, [el("span", { className: "sr-only" }, [el("span", { dataset: { i18n: "you" }, text: t("you") }), ": "]), text, receipt]),
    ]);
}
function assistantShell() {
    const body = el("div", { className: "rich" });
    const foot = el("div", { className: "msg-foot" });
    return { node: el("div", { className: "msg msg-ai" }, [body, foot]), body, foot };
}
function cutNote() {
    return el("p", { className: "stopped", dataset: { i18n: "answerCut" }, text: t("answerCut") });
}
function messageNode(message) {
    if (message.role === "user")
        return userMessageNode(message.content);
    const shell = assistantShell();
    renderRich(shell.body, message.content);
    if (message.cut)
        shell.body.append(cutNote());
    fillFoot(shell.foot, message.by, () => message.content);
    return shell.node;
}
export function renderConversation() {
    const { messages } = openChat();
    byId("log-col", HTMLElement).replaceChildren(...messages.map(messageNode));
    setChatEmpty(messages.length === 0);
    log().scrollTop = log().scrollHeight;
}
export async function sendChat(prompt, onSaved, extra) {
    const scroller = log();
    const model = currentModel();
    const prior = apiHistory(openChat().messages);
    hideSaveNote();
    appendMessage({ role: "user", content: prompt });
    saveOpenChat(model);
    onSaved();
    setChatEmpty(false);
    const shell = assistantShell();
    shell.body.append(thinkingNode());
    byId("log-col", HTMLElement).append(userMessageNode(prompt, extra?.images?.length, extra?.blocks?.length), shell.node);
    scroller.scrollTop = scroller.scrollHeight;
    beginRun();
    const controller = runController();
    const renderer = frameRenderer((text) => renderRich(shell.body, text), scroller);
    // Whether the reader was following the answer when it ended; someone who scrolled up stays put.
    let stick = true;
    let meta = null;
    // Read through a function: the value is set in a callback, which flow analysis does not follow.
    const currentMeta = () => meta;
    const by = () => {
        const value = currentMeta();
        return value && (value.provider || value.model) ? { provider: value.provider, model: value.model } : undefined;
    };
    const keepAnswer = (cut) => {
        const who = by();
        appendMessage({ role: "assistant", content: renderer.text, ...(who ? { by: who } : {}), ...(cut ? { cut: true } : {}) });
        saveOpenChat(model);
        onSaved();
    };
    try {
        await streamChat({
            model,
            messages: [...prior, { role: "user", content: [prompt, ...(extra?.blocks ?? [])].join("\n\n") }],
            ...(extra?.images ? { images: extra.images } : {}),
            signal: controller.signal,
            onMeta: (value) => {
                meta = value;
                fillFoot(shell.foot, by(), () => renderer.text);
            },
            onDelta: (delta) => renderer.push(delta),
        });
        stick = isNearBottom(scroller);
        renderer.flush();
        if (!shell.foot.hasChildNodes() && renderer.text.trim())
            fillFoot(shell.foot, by(), () => renderer.text);
        keepAnswer(false);
        if (renderer.text.trim())
            inviteAfterUse();
        const answered = currentMeta();
        announce("pg-status", answered ? partsText([part("answerDone", { p: { provider: answered.provider } })]) : t("answerDone", { p: model }));
        return true;
    }
    catch (error) {
        stick = isNearBottom(scroller);
        renderer.flush();
        const info = friendlyError(error);
        if (renderer.text.trim()) {
            keepAnswer(true);
            shell.body.append(errorNode(info));
        }
        else {
            shell.body.replaceChildren(errorNode(info));
            shell.foot.replaceChildren();
        }
        announce("pg-status", partsText(info.parts));
        return false;
    }
    finally {
        endRun();
        if (stick)
            scroller.scrollTop = scroller.scrollHeight;
    }
}
