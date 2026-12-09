/**
 * A server card (web spec §1.5, §5.4) drawn in place: title, body and one button per offered option, in
 * the card's order. The preselected option (Cancel on confirms) has focus, Esc answers the cancel value,
 * and every text lands in a text node. Unknown kinds render the same way.
 */
import { el } from "../dom.js";
import { localized } from "../i18n.js";
import type { WireCard } from "../../src/web/protocol.js";

export function cardNode(card: WireCard, labelId: string, onAnswer: (value: string) => void): HTMLElement {
  let answered = false;
  const answer = (value: string): void => {
    if (answered) return;
    answered = true;
    onAnswer(value);
  };
  const buttons = card.options.map((option) =>
    el("button", {
      type: "button",
      className: option.value === card.cancelValue ? "btn" : "btn btn-primary",
      dataset: { value: option.value },
      text: localized(option.label),
    }),
  );
  for (const button of buttons) button.addEventListener("click", () => answer(button.dataset.value ?? card.cancelValue));
  const node = el("div", { className: "card-confirm", role: "alertdialog", "aria-labelledby": labelId, dataset: { tone: card.tone } }, [
    el("p", { className: "card-title", id: labelId, text: localized(card.title) }),
    ...card.body.map((line) => el("p", { className: "card-body", text: localized(line) })),
    el("div", { className: "set-actions" }, buttons),
  ]);
  node.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    answer(card.cancelValue);
  });
  return node;
}

/** Focuses the card's preselected option. */
export function focusDefault(node: HTMLElement, card: WireCard): void {
  const button = [...node.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.dataset.value === card.defaultValue);
  button?.focus();
}
