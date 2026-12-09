/**
 * A folder card this tab did not ask for, folded into one line (S5-R3-01, S5-R3-03): «Otra pestaña o sesión
 * quiere abrir ~/proyectos/p5 · Ver». Another session's question names its folder but does not take this
 * page's room or keys; «Ver» unfolds the card and moves focus into it, where ↓, a click and Esc work as
 * its hint says. The card's own guard still applies (guard.ts): unfolding it answers and arms nothing.
 */
import { el } from "../dom.js";
import { t } from "../i18n.js";
import type { PromptWire } from "../../src/web/protocol.js";
import { revealText } from "./reveal.js";

/** The folder the card names (spelled by the server, S5-R2-01), if it names one. */
function folderOf(prompt: PromptWire): string | undefined {
  const folder = prompt.detail?.folder;
  return typeof folder === "string" && folder !== "" ? revealText(folder) : undefined;
}

export interface FoldedCard {
  /** The bar and the card under it, for the hub region. */
  readonly nodes: readonly HTMLElement[];
  /** Folds the card again (this page's own card arrived: one question at a time). */
  fold(): void;
}

/** `card` folded under its bar. */
export function foldedForeignCard(prompt: PromptWire, card: HTMLElement): FoldedCard {
  const folder = folderOf(prompt);
  card.id = `hub-card-${prompt.id}`;
  card.hidden = true;
  const toggle = el("button", { type: "button", className: "btn hub-bar-toggle", "aria-expanded": "false", "aria-controls": card.id, text: t("hubForeignShow") });
  const text = el("p", { className: "hub-bar-text" }, folder !== undefined
    ? [el("span", { text: `${t("hubForeignOpens")} ` }), el("strong", { className: "hub-bar-folder", text: folder })]
    : [el("span", { text: t("hubForeignAsks") })]);
  const show = (open: boolean): void => {
    const focusInCard = card.contains(document.activeElement);
    card.hidden = !open;
    toggle.setAttribute("aria-expanded", String(open));
    toggle.textContent = t(open ? "hubForeignHide" : "hubForeignShow");
    if (open) card.focus({ preventScroll: true });
    else if (focusInCard) toggle.focus();
  };
  toggle.addEventListener("click", () => show(toggle.getAttribute("aria-expanded") !== "true"));
  return {
    nodes: [el("div", { className: "hub-bar", dataset: { promptId: prompt.id } }, [text, toggle]), card],
    fold: () => {
      if (toggle.getAttribute("aria-expanded") === "true") show(false);
    },
  };
}
