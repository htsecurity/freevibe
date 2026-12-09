/**
 * The ask-then-act flow of the S8 pages (§2.9): the route opens a server card, the page draws it in
 * `host`, sends the chosen answer, and tells the caller whether the action was confirmed.
 */
import type { AwaitingConsent } from "../../src/web/protocol.js";
import { planePost } from "../api.js";
import { checks, type PlaneResult } from "../envelope.js";
import { cardNode, focusDefault } from "./card.js";

export type ConfirmOutcome = "confirmed" | "cancelled" | "failed";

/**
 * S8-R2-06: where keyboard focus goes once a card closes: back to the control that opened it, or, when a
 * re-render replaced that control, to the heading of the page the card was on (never the document body).
 */
export function returnFocus(opener: Element | null, host: HTMLElement): void {
  if (opener instanceof HTMLElement && opener.isConnected && !opener.closest("[hidden]")) return opener.focus();
  const page = host.closest<HTMLElement>(".page, .settings-col, main") ?? document.body;
  page.querySelector<HTMLElement>("h1[tabindex], h2[tabindex]")?.focus();
}

export async function confirmThrough(opened: Promise<PlaneResult<AwaitingConsent>>, host: HTMLElement, labelId: string, confirmValue = "yes"): Promise<ConfirmOutcome> {
  const opener = document.activeElement;
  const result = await opened;
  if (!result.ok) return "failed";
  const { card, id } = result.data.prompt;
  const value = await new Promise<string>((resolve) => {
    const node = cardNode(card, labelId, resolve);
    host.replaceChildren(node);
    focusDefault(node, card);
  });
  host.replaceChildren();
  returnFocus(opener, host);
  const answer = await planePost(`/app/api/prompts/${id}/answer`, { value }, checks.any);
  if (!answer.ok) return "failed";
  return value === confirmValue ? "confirmed" : "cancelled";
}

/** Shows `text` in a status banner, or hides it. */
export function setNote(node: HTMLElement, text: string | undefined, tone?: "error"): void {
  node.hidden = text === undefined;
  node.textContent = text ?? "";
  if (tone === undefined) delete node.dataset.tone;
  else node.dataset.tone = tone;
}

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
