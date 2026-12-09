/** Shared pieces of answers: the waiting dots and the error note (server detail behind "Detalles"). */
import { el } from "../dom.js";
import { setLocalText, t } from "../i18n.js";
import type { FriendlyError, Part } from "../sse.js";

export function localNode<K extends "p" | "span">(tag: K, className: string | null, parts: readonly Part[]): HTMLElementTagNameMap[K] {
  const node = el(tag, className ? { className } : null);
  setLocalText(node, parts);
  return node;
}

export function errorNode(error: FriendlyError): HTMLElement {
  if (error.stopped) return localNode("p", "stopped", error.parts);
  const children: HTMLElement[] = [localNode("p", null, error.parts)];
  if (error.detail) {
    children.push(
      el("details", { className: "err-more" }, [
        el("summary", { dataset: { i18n: "errDetails" }, text: t("errDetails") }),
        el("p", { className: "detail", text: error.detail }),
      ]),
    );
  }
  return el("div", { className: "err", role: "alert" }, children);
}

export function thinkingNode(): HTMLElement {
  return el("span", { className: "thinking", role: "img", dataset: { i18nAria: "waiting" }, "aria-label": t("waiting") }, [el("i"), el("i"), el("i")]);
}

const NEAR_BOTTOM_PX = 80;

export function isNearBottom(scroller: HTMLElement): boolean {
  return scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < NEAR_BOTTOM_PX;
}

export interface FrameRenderer {
  push(delta: string): void;
  flush(): void;
  readonly text: string;
}

/** Re-renders streamed text at most once per animation frame. */
export function frameRenderer(render: (text: string) => void, scroller: HTMLElement | null): FrameRenderer {
  let text = "";
  let frame = 0;
  // Renders now and cancels any queued frame, so a note appended after the final flush survives.
  const flush = (): void => {
    if (frame) window.cancelAnimationFrame(frame);
    frame = 0;
    const nearBottom = scroller ? isNearBottom(scroller) : false;
    render(text);
    if (scroller && nearBottom) scroller.scrollTop = scroller.scrollHeight;
  };
  return {
    push(delta) {
      text += delta;
      if (!frame) frame = window.requestAnimationFrame(flush);
    },
    flush,
    get text() {
      return text;
    },
  };
}
