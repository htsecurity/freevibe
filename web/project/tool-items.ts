/**
 * The S6 transcript items as DOM (web spec §5.3): the `!` output card (P03: where it ran, the output and
 * "Enviado a la IA" or why not), a typed command's info card (S6 `card`: /seguridad, /loops, /salida,
 * /estadisticas, /contexto) and the handoff card a resumed conversation ends with (P17). Text only
 * (textContent), so nothing a command printed can become markup (SC-9).
 */
import { el } from "../dom.js";
import { localized, t } from "../i18n.js";
import { handoffRows } from "./handoff-rows.js";
import type { Item } from "./model.js";
import { revealText } from "./reveal.js";

/** Output rows a `!` card shows before "Salida completa" (the whole text is one click away). */
const SHELL_ROWS = 40;

/**
 * The output of a `!` card (P23, S6-R1-11): the last rows, labelled as such, and "Salida completa (n
 * líneas)" to unfold the whole text in place (the card holds it all) or fold it back.
 */
function shellOutput(output: string): HTMLElement[] {
  // A command's last newline ends its last row; it is not a row of its own.
  const rows = output.replace(/\n+$/u, "").split("\n");
  const cut = rows.length > SHELL_ROWS;
  const code = el("code", { text: (cut ? rows.slice(-SHELL_ROWS) : rows).join("\n") });
  const pre = el("pre", { className: "tool-output", tabindex: "0", "aria-label": cut ? t("outputTail", { n: SHELL_ROWS }) : t("outputLabel") }, [code]);
  if (!cut) return [pre];
  const toggle = el("button", { type: "button", className: "btn btn-ghost out-full", "aria-expanded": "false", text: t("outputUnfold", { n: rows.length }) });
  toggle.addEventListener("click", () => {
    const open = toggle.getAttribute("aria-expanded") !== "true";
    code.textContent = (open ? rows : rows.slice(-SHELL_ROWS)).join("\n");
    pre.setAttribute("aria-label", open ? t("toolOutput") : t("outputTail", { n: SHELL_ROWS }));
    toggle.setAttribute("aria-expanded", String(open));
    toggle.textContent = open ? t("outputFold") : t("outputUnfold", { n: rows.length });
  });
  return [pre, el("p", { className: "out-actions" }, [toggle])];
}

export function shellNode(item: Extract<Item, { kind: "shell" }>): HTMLElement {
  return el("div", { className: "msg tool shell-card", dataset: { state: "ok", sent: String(item.sentToModel) } }, [
    el("p", { className: "tool-head" }, [
      el("span", { className: "tool-name", text: "!" }),
      el("code", { className: "tool-target", text: revealText(item.command) }),
      el("span", { className: "tool-state", text: t(item.where === "sandbox" ? "shellSandbox" : "shellHost") }),
    ]),
    ...(item.output.trim() === "" ? [] : shellOutput(item.output)),
    el("p", { className: "shell-sent", dataset: { tone: item.sentToModel ? "info" : "warn" }, text: t(item.sentToModel ? "shellSent" : "shellNotSent") }),
  ]);
}

export function cardNode(item: Extract<Item, { kind: "card" }>): HTMLElement {
  const { card } = item;
  const rows = card.lines.map((line) => el("li", { className: "info-row", dataset: { tone: line.tone ?? "" } }, [
    line.label !== undefined ? el("span", { className: "info-label", text: localized(line.label) }) : null,
    el("span", { className: "info-text", text: localized(line.text) }),
  ]));
  return el("section", { className: "msg info-card", dataset: { kind: card.kind }, "aria-label": localized(card.title) }, [
    el("p", { className: "info-title", text: localized(card.title) }),
    rows.length > 0 ? el("ul", { className: "info-rows" }, rows) : null,
    card.text !== undefined ? el("pre", { className: "tool-output info-pre", tabindex: "0", "aria-label": localized(card.title) }, [el("code", { text: card.text })]) : null,
  ]);
}

export function handoffNode(item: Extract<Item, { kind: "handoff" }>): HTMLElement {
  const handoff = item.handoff;
  if (handoff === undefined) return el("p", { className: "msg line", dataset: { tone: "info" }, text: item.text !== undefined ? localized(item.text) : t("sessionResumed") });
  const rows = handoffRows(handoff, t);
  return el("section", { className: "msg info-card handoff-card", "aria-label": t("handoffTitle") }, [
    el("p", { className: "info-title", text: t("handoffTitle") }),
    el("ul", { className: "info-rows" }, rows.map((row) => el("li", { className: "info-row" }, [el("span", { className: "info-text", text: row })]))),
  ]);
}
