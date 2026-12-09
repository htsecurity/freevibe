import { planePost } from "../api.js";
import { checks } from "../envelope.js";
import { cardNode, focusDefault } from "./card.js";
/**
 * S8-R2-06: where keyboard focus goes once a card closes: back to the control that opened it, or, when a
 * re-render replaced that control, to the heading of the page the card was on (never the document body).
 */
export function returnFocus(opener, host) {
    if (opener instanceof HTMLElement && opener.isConnected && !opener.closest("[hidden]"))
        return opener.focus();
    const page = host.closest(".page, .settings-col, main") ?? document.body;
    page.querySelector("h1[tabindex], h2[tabindex]")?.focus();
}
export async function confirmThrough(opened, host, labelId, confirmValue = "yes") {
    const opener = document.activeElement;
    const result = await opened;
    if (!result.ok)
        return "failed";
    const { card, id } = result.data.prompt;
    const value = await new Promise((resolve) => {
        const node = cardNode(card, labelId, resolve);
        host.replaceChildren(node);
        focusDefault(node, card);
    });
    host.replaceChildren();
    returnFocus(opener, host);
    const answer = await planePost(`/app/api/prompts/${id}/answer`, { value }, checks.any);
    if (!answer.ok)
        return "failed";
    return value === confirmValue ? "confirmed" : "cancelled";
}
/** Shows `text` in a status banner, or hides it. */
export function setNote(node, text, tone) {
    node.hidden = text === undefined;
    node.textContent = text ?? "";
    if (tone === undefined)
        delete node.dataset.tone;
    else
        node.dataset.tone = tone;
}
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
