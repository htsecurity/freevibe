/**
 * The composer's `@` files (web spec §2.4 `POST /files`, P02): while the caret ends an `@` word the page
 * asks the server (the TUI's completeFile, the text in the body, F13) and shows the matches above the box;
 * protected names are greyed and cannot be picked. ↑↓ move, Enter or Tab picks, Esc closes; while a card
 * waits, ↑↓ and Enter stay the card's (§5.4) and a click picks. The files the text names show as chips
 * with ×. A chat-only workspace has no files: no list, no chips.
 */
import { planePost } from "../api.js";
import { byId, el } from "../dom.js";
import { t } from "../i18n.js";
import type { FileCompleteResponse } from "../../src/web/protocol.js";
import { atWordBefore, fileChips, pickFile, removeChip } from "./file-words.js";
import { isRecord } from "./wire-check.js";

/** Wait this long after the last key before asking, so fast typing sends one request. */
const ASK_DELAY_MS = 120;

export interface FileCompleteDeps {
  readonly pid: () => string | undefined;
  readonly chatOnly: () => boolean;
  /** A permission card waits: its keys come first (§5.4). */
  readonly cardPending: () => boolean;
  /** The box changed (grow, Send/Stop). */
  readonly changed: () => void;
}

export interface FileComplete {
  /** Redraws the chips (after the text changed from outside: a held draft, a send). */
  refresh(): void;
  close(): void;
}

function itemOf(value: unknown): FileCompleteResponse["items"][number] | undefined {
  if (!isRecord(value) || typeof value.label !== "string" || typeof value.value !== "string") return undefined;
  return { label: value.label, value: value.value, protected: value.protected === true };
}

function completeOf(value: unknown): FileCompleteResponse | undefined {
  if (!isRecord(value) || !isRecord(value.replace) || !Array.isArray(value.items)) return undefined;
  const { from, to } = value.replace;
  if (typeof from !== "number" || typeof to !== "number") return undefined;
  return { replace: { from, to }, items: value.items.flatMap((item: unknown) => itemOf(item) ?? []) };
}

export function initFileComplete(deps: FileCompleteDeps): FileComplete {
  const box = byId("proj-prompt", HTMLTextAreaElement);
  const list = byId("proj-files", HTMLElement);
  const chips = byId("proj-chips", HTMLElement);
  let shown: FileCompleteResponse | undefined;
  let index = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let asked = 0;

  const open = (): boolean => shown !== undefined && shown.items.length > 0;

  function close(): void {
    shown = undefined;
    list.hidden = true;
    list.replaceChildren();
    box.setAttribute("aria-expanded", "false");
    box.removeAttribute("aria-activedescendant");
  }

  function pick(item: FileCompleteResponse["items"][number], replace: FileCompleteResponse["replace"]): void {
    if (item.protected) return;
    const next = pickFile(box.value, replace, item.value);
    box.value = next.text;
    box.setSelectionRange(next.caret, next.caret);
    box.focus();
    close();
    renderChips();
    deps.changed();
    if (item.value.endsWith("/")) schedule();
  }

  function renderList(): void {
    if (shown === undefined || shown.items.length === 0) return close();
    const current = shown;
    list.replaceChildren(...current.items.map((item, at) => {
      const option = el("li", {
        className: "file-opt", id: `proj-file-${at}`, role: "option", "aria-selected": String(at === index),
        ...(item.protected ? { "aria-disabled": "true" } : {}),
      }, [el("span", { className: "file-name", text: item.label }), item.protected ? el("span", { className: "file-tag", text: t("fileProtected") }) : null]);
      option.addEventListener("mousedown", (event) => {
        event.preventDefault();
        pick(item, current.replace);
      });
      return option;
    }));
    list.hidden = false;
    box.setAttribute("aria-expanded", "true");
    box.setAttribute("aria-activedescendant", `proj-file-${index}`);
  }

  async function ask(): Promise<void> {
    const pid = deps.pid();
    const caret = box.selectionStart;
    if (pid === undefined || deps.chatOnly() || box.selectionEnd !== caret || !atWordBefore(box.value, caret)) return close();
    const mine = ++asked;
    const result = await planePost(`/app/api/projects/${pid}/files`, { text: box.value, cursor: caret }, completeOf);
    if (mine !== asked) return;
    if (!result.ok) return close();
    shown = result.data;
    index = Math.max(0, result.data.items.findIndex((item) => !item.protected));
    renderList();
  }

  function schedule(): void {
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => void ask(), ASK_DELAY_MS);
  }

  function renderChips(): void {
    const names = deps.chatOnly() ? [] : fileChips(box.value);
    chips.hidden = names.length === 0;
    chips.replaceChildren(...names.map((name) => {
      const remove = el("button", { type: "button", className: "file-chip-del", "aria-label": t("fileRemove", { name }), text: "×" });
      remove.addEventListener("click", () => {
        box.value = removeChip(box.value, name);
        renderChips();
        deps.changed();
        box.focus();
      });
      return el("span", { className: "file-chip" }, [el("span", { className: "file-chip-name", text: name }), remove]);
    }));
  }

  function move(step: number): void {
    if (shown === undefined) return;
    const count = shown.items.length;
    index = (index + step + count) % count;
    renderList();
  }

  // Capture: runs before the composer's own Enter handler on the same box.
  box.addEventListener("keydown", (event) => {
    if (!open() || event.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      return close();
    }
    if (deps.cardPending()) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      return move(event.key === "ArrowDown" ? 1 : -1);
    }
    const item = shown?.items[index];
    if ((event.key === "Enter" && !event.shiftKey) || event.key === "Tab") {
      if (item === undefined || shown === undefined || item.protected) return;
      event.preventDefault();
      pick(item, shown.replace);
    }
  }, true);
  box.addEventListener("input", () => {
    renderChips();
    schedule();
  });
  box.addEventListener("click", schedule);
  box.addEventListener("blur", () => setTimeout(close, ASK_DELAY_MS));

  return { refresh: renderChips, close };
}
