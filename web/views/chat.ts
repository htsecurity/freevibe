/** Chat rápido (P102): the conversation view and one streamed answer. Ported from the dashboard. */
import type { InputImage } from "../project/image-format.js";
import {messageContent,quoteButton} from "../project/message-tools.js";
import { inviteAfterUse } from "../star.js";
import { announce, byId, el, iconSpan } from "../dom.js";
import { apiHistory, type AnsweredBy, type ChatMessage } from "../chat-store.js";
import { streamChat } from "../gateway.js";
import { part, partsText, setLocalText, t } from "../i18n.js";
import { renderRich } from "../md.js";
import { friendlyError } from "../sse.js";
import { appendMessage, hideSaveNote, openChat, saveOpenChat } from "./chats.js";
import { copyWithIcon } from "./clipboard.js";
import { errorNode, frameRenderer, isNearBottom, thinkingNode } from "./feedback.js";
import { currentModel } from "./models.js";
import { beginRun, endRun, runController } from "./run.js";

const log = (): HTMLElement => byId("log", HTMLElement);

function setChatEmpty(empty: boolean): void {
  const page = byId("page-chat", HTMLElement);
  if (empty) page.dataset.empty = "true";
  else delete page.dataset.empty;
}

function byLine(by: AnsweredBy): HTMLElement {
  const node = el("span", { className: "by" });
  setLocalText(node, [part("answeredBy", { p: { provider: by.provider }, m: by.model })]);
  return node;
}

function copyAnswerButton(getText: () => string): HTMLButtonElement {
  const button = el("button", { type: "button", className: "icon-btn", dataset: { i18nAria: "copyAnswer" }, "aria-label": t("copyAnswer") }, [iconSpan("copy")]);
  button.addEventListener("click", () => void copyWithIcon(button, getText()));
  return button;
}

function fillFoot(foot: HTMLElement, by: AnsweredBy | undefined, getText: () => string): void {
  // replaceChildren turns null into the text "null", so pass only real nodes.
  foot.replaceChildren(...(by ? [byLine(by)] : []), quoteButton(), copyAnswerButton(getText));
}

function userMessageNode(body: string,n?:number,k?:number): HTMLElement {
  const {text,receipt}=messageContent(body,n,k);
  return el("div", { className: "msg msg-user" }, [
    // Only the word is translated (and re-translated on a language switch); the separator stays.
    el("div", { className: "bubble" }, [el("span", { className: "sr-only" }, [el("span", { dataset: { i18n: "you" }, text: t("you") }), ": "]), text,receipt]),
  ]);
}

interface AssistantShell {
  readonly node: HTMLElement;
  readonly body: HTMLElement;
  readonly foot: HTMLElement;
}

function assistantShell(): AssistantShell {
  const body = el("div", { className: "rich" });
  const foot = el("div", { className: "msg-foot" });
  return { node: el("div", { className: "msg msg-ai" }, [body, foot]), body, foot };
}

function cutNote(): HTMLElement {
  return el("p", { className: "stopped", dataset: { i18n: "answerCut" }, text: t("answerCut") });
}

function messageNode(message: ChatMessage): HTMLElement {
  if (message.role === "user") return userMessageNode(message.content);
  const shell = assistantShell();
  renderRich(shell.body, message.content);
  if (message.cut) shell.body.append(cutNote());
  fillFoot(shell.foot, message.by, () => message.content);
  return shell.node;
}

export function renderConversation(): void {
  const { messages } = openChat();
  byId("log-col", HTMLElement).replaceChildren(...messages.map(messageNode));
  setChatEmpty(messages.length === 0);
  log().scrollTop = log().scrollHeight;
}

interface Meta {
  readonly provider: string;
  readonly model: string;
}

export async function sendChat(prompt: string, onSaved: () => void,extra?:{
  images?:readonly InputImage[];blocks?:readonly string[];
}): Promise<boolean> {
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
  byId("log-col", HTMLElement).append(userMessageNode(prompt,extra?.images?.length,extra?.blocks?.length), shell.node);
  scroller.scrollTop = scroller.scrollHeight;

  beginRun();
  const controller = runController();
  const renderer = frameRenderer((text) => renderRich(shell.body, text), scroller);
  // Whether the reader was following the answer when it ended; someone who scrolled up stays put.
  let stick = true;
  let meta: Meta | null = null;
  // Read through a function: the value is set in a callback, which flow analysis does not follow.
  const currentMeta = (): Meta | null => meta;
  const by = (): AnsweredBy | undefined => {
    const value = currentMeta();
    return value && (value.provider || value.model) ? { provider: value.provider, model: value.model } : undefined;
  };
  const keepAnswer = (cut: boolean): void => {
    const who = by();
    appendMessage({ role: "assistant", content: renderer.text, ...(who ? { by: who } : {}), ...(cut ? { cut: true as const } : {}) });
    saveOpenChat(model);
    onSaved();
  };
  try {
    await streamChat({
      model,
      messages: [...prior, { role: "user", content:[prompt,...(extra?.blocks??[])].join("\n\n") }],
      ...(extra?.images?{images:extra.images}:{}),
      signal: controller.signal,
      onMeta: (value) => {
        meta = value;
        fillFoot(shell.foot, by(), () => renderer.text);
      },
      onDelta: (delta) => renderer.push(delta),
    });
    stick = isNearBottom(scroller);
    renderer.flush();
    if(!shell.foot.hasChildNodes()&&renderer.text.trim())fillFoot(shell.foot,by(),()=>renderer.text);
    keepAnswer(false);
    if(renderer.text.trim())inviteAfterUse();
    const answered = currentMeta();
    announce("pg-status", answered ? partsText([part("answerDone", { p: { provider: answered.provider } })]) : t("answerDone", { p: model }));
    return true;
  } catch (error) {
    stick = isNearBottom(scroller);
    renderer.flush();
    const info = friendlyError(error);
    if (renderer.text.trim()) {
      keepAnswer(true);
      shell.body.append(errorNode(info));
    } else {
      shell.body.replaceChildren(errorNode(info));
      shell.foot.replaceChildren();
    }
    announce("pg-status", partsText(info.parts));
    return false;
  } finally {
    endRun();
    if (stick) scroller.scrollTop = scroller.scrollHeight;
  }
}
