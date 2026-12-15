/**
 * The open Chat rápido conversation and its copy in this browser (P102, P107): which chat is open, its
 * messages, and the save note that says when saving lost something. Ported from the dashboard.
 */
import { byId } from "../dom.js";
import { addSaveLoss, capChatMessages, chatTitle, CHATS_KEY, NO_SAVE_LOSS, parseChats, saveLossParts, storedMessage, writeChats, type ChatMessage, type SaveLoss, type SavedChat, type WriteResult } from "../chat-store.js";
import { setLocalText } from "../i18n.js";
import { storageGet, storageSet } from "../storage.js";

interface OpenChat {
  readonly id: string | null;
  readonly savedAt: number;
  readonly messages: readonly ChatMessage[];
}

let open: OpenChat = { id: null, savedAt: 0, messages: [] };
let loss: SaveLoss = NO_SAVE_LOSS;

export function openChat(): OpenChat {
  return open;
}

const listeners=new Set<(from:string|null,assigned:boolean)=>void>();
export function onChatChange(listener:(from:string|null,assigned:boolean)=>void):void {listeners.add(listener);}
export function setOpenChat(next: OpenChat): void {
  const prior=open.id;
  open = next;
  for(const change of listeners)change(prior,false);
}

export function appendMessage(message: ChatMessage): void {
  open = { ...open, messages: [...open.messages, message] };
}

export function saveFailed(): boolean {
  return loss.failed;
}

export function readChats(): SavedChat[] {
  return parseChats(storageGet(CHATS_KEY));
}

export function storeChats(chats: readonly SavedChat[], keepId: string | null): WriteResult {
  return writeChats(chats, keepId, (text) => storageSet(CHATS_KEY, text));
}

function newChatId(): string {
  return typeof window.crypto.randomUUID === "function" ? window.crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** Saves the open chat; another tab's newer copy of it is kept as a separate chat rather than overwritten. */
export function saveOpenChat(model: string): void {
  const firstUser = open.messages.find((message) => message.role === "user");
  if (!firstUser) return;
  const saved = readChats();
  const stored = open.id ? saved.find((chat) => chat.id === open.id) : undefined;
  const before=open.id;
  if (!open.id || (stored && stored.updatedAt > open.savedAt)) open = { ...open, id: newChatId(), savedAt: 0 };
  const messages = open.messages.map(storedMessage);
  const capped = capChatMessages(messages);
  const record: SavedChat = { id: open.id ?? newChatId(), title: chatTitle(firstUser.content), model, updatedAt: Math.max(Date.now(), open.savedAt + 1), messages: capped };
  const result = storeChats([record, ...saved.filter((chat) => chat.id !== record.id)], record.id);
  if (result.saved) open = { ...open, id: record.id, savedAt: record.updatedAt };
  showSaveNote(result, capped.length < messages.length);
  for(const change of listeners)change(before,before!==open.id);
}

/**
 * Tells the user when saving lost something. A turn saves twice (question, then answer), so losses add up
 * until the next send clears them; a clean save never hides a loss the earlier save reported.
 */
function showSaveNote(result: WriteResult, capped: boolean): void {
  loss = addSaveLoss(loss, result, capped);
  const parts = saveLossParts(loss);
  const note = byId("save-note", HTMLElement);
  note.hidden = parts.length === 0;
  if (parts.length) setLocalText(note, parts, " ");
}

export function hideSaveNote(): void {
  loss = NO_SAVE_LOSS;
  byId("save-note", HTMLElement).hidden = true;
}
