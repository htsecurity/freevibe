import type { CardSpec } from "../../agent/service/card-spec.js";
import type { ChoicePrompt } from "../../tui/screen.js";
import { cardText } from "./format.js";

/**
 * The TUI's generic renderer for a broker prompt it has no own view for (web spec §1.6 `cardPrompt`): the
 * card's title, body and options in the process language, its default preselected, its cancel value on
 * Esc. Bodies are prose (they wrap at spaces). Option notes, fields and links are not drawn here: a card
 * that needs them has its own view (permission prompts, the quota card).
 */
export function cardPrompt(card: CardSpec): ChoicePrompt<string> {
  const options = card.options.map((option) => ({ value: option.value, label: cardText(option.label), ...(option.detail ? { detail: cardText(option.detail) } : {}) }));
  return {
    title: cardText(card.title),
    body: card.body.map(cardText),
    bodyWrap: "words",
    options,
    initialIndex: Math.max(0, card.options.findIndex((option) => option.value === card.defaultValue)),
    cancelValue: card.cancelValue,
    tone: card.tone === "danger" ? "danger" : "normal",
    ...(card.keyGuardMs > 0 ? { keyGuardMs: card.keyGuardMs } : {}),
  };
}
