/**
 * Ajustes › Sistema "Cambiar la clave del gateway" (F11, D13, §5.6): asks `confirm/token-rotate` on the
 * server and draws its card here; after "Sí" the gateway answers only to the new key, so the page forgets
 * the old one and the next Chat rápido or Mostrar asks for the new one.
 */
import { byId } from "../dom.js";
import { hasAppSession, planePost } from "../api.js";
import { checks } from "../envelope.js";
import { forgetGatewayToken } from "../gateway.js";
import { t } from "../i18n.js";
import type { MessageKey } from "../i18n-strings.js";
import { cardNode, focusDefault } from "./card.js";
import { hideKey } from "./connect.js";

const CARD_LABEL = "rotate-card-title";

function note(key: MessageKey | undefined, tone?: "error"): void {
  const banner = byId("rotate-note", HTMLElement);
  banner.hidden = key === undefined;
  if (key === undefined) return;
  banner.dataset.i18n = key;
  banner.textContent = t(key);
  if (tone === undefined) delete banner.dataset.tone;
  else banner.dataset.tone = tone;
}

function closeCard(): void {
  byId("rotate-card", HTMLElement).replaceChildren();
  const button = byId("rotate-token", HTMLButtonElement);
  button.disabled = false;
  button.focus();
}

async function answer(promptId: string, value: string): Promise<void> {
  const result = await planePost(`/app/api/prompts/${promptId}/answer`, { value }, checks.closed);
  closeCard();
  if (!result.ok) return note("rotateFailed", "error");
  if (value !== "yes") return note(undefined);
  forgetGatewayToken();
  hideKey();
  note("rotateDone");
}

async function ask(): Promise<void> {
  const button = byId("rotate-token", HTMLButtonElement);
  button.disabled = true;
  note(undefined);
  const result = await planePost("/app/api/tools/connection/rotate", {}, checks.consent);
  if (!result.ok) {
    button.disabled = false;
    return note("rotateFailed", "error");
  }
  const { card, id } = result.data.prompt;
  const node = cardNode(card, CARD_LABEL, (value) => void answer(id, value));
  byId("rotate-card", HTMLElement).replaceChildren(node);
  focusDefault(node, card);
}

/** Shows the section only with an app session (the route needs one). */
export function renderRotate(): void {
  byId("rotate-group", HTMLElement).hidden = !hasAppSession();
}

export function initRotate(): void {
  byId("rotate-token", HTMLButtonElement).addEventListener("click", () => void ask());
}
