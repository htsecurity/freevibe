/**
 * A consent card drawn inside a settings section (the token-rotate pattern, §2.9): the server's card, its
 * cancel option focused (§8.4: Cancelar is the default of a paid consent, so a stray Enter never spends),
 * and the answer posted to `/prompts/:id/answer`. `done` gets the value and
 * whether the server took it; the answer route waits for the bound action, so the page can reload then.
 */
import { planePost } from "../api.js";
import { checks } from "../envelope.js";
import type { AwaitingConsent } from "../../src/web/protocol.js";
import { cardNode, focusDefault } from "./card.js";

export function showInlineConsent(host: HTMLElement, labelId: string, consent: AwaitingConsent, done: (value: string, ok: boolean) => void): void {
  const { card, id } = consent.prompt;
  const node = cardNode(card, labelId, (value) => {
    void planePost(`/app/api/prompts/${id}/answer`, { value }, checks.closed).then((result) => {
      host.replaceChildren();
      done(value, result.ok);
    });
  });
  host.replaceChildren(node);
  focusDefault(node, { ...card, defaultValue: card.cancelValue });
}
