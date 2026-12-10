/**
 * Ayuda (web spec §5.6 "?", P81): `?` outside a text field, or the help button, opens a dialog with the
 * TUI's short help (the same groups as `/ayuda`), "Ver todos" with every command by group (`/ayuda todo`),
 * a detail view per command with its names in this language (`/ayuda <cmd>`), the keyboard shortcuts and
 * the documentation link. Commands come from `/meta`, read once when the dialog first opens.
 */
import type { CommandMeta } from "../../src/web/protocol.js";
import { planeGet } from "../api.js";
import { adminChecks, type HelpMeta } from "../admin-checks.js";
import { el } from "../dom.js";
import { lang, localized, onLangChange, t } from "../i18n.js";
import type { MessageKey } from "../i18n-strings.js";

/** Set at runtime: the shell loads nothing from, and names no, other host (SC-7). */
const DOCS_URL = "https://github.com/htsecurity/freevibe#readme";
const WEB_KIND_KEYS: Readonly<Record<string, MessageKey>> = { action: "helpWebAction", panel: "helpWebPanel", card: "helpWebCard", "terminal-only": "helpWebTerminal" };

type View = { readonly kind: "key" } | { readonly kind: "all" } | { readonly kind: "detail"; readonly id: string; readonly back: "key" | "all" };

let meta: HelpMeta | undefined;
let failed = false;
let view: View = { kind: "key" };

const dialog = (): HTMLDialogElement => document.getElementById("help-dialog") as HTMLDialogElement;
const part = (id: string): HTMLElement => document.getElementById(id) as HTMLElement;
const primaryName = (command: CommandMeta): string => command.names[lang()][0] ?? command.id;

function typing(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement;
}

function button(text: string, onClick: () => void, className = "btn btn-ghost"): HTMLButtonElement {
  const node = el("button", { type: "button", className, text });
  node.addEventListener("click", onClick);
  return node;
}

function commandRow(command: CommandMeta, back: "key" | "all"): HTMLElement {
  return el("li", { className: "row help-cmd" }, [
    button(primaryName(command), () => show({ kind: "detail", id: command.id, back }), "btn btn-ghost help-name"),
    el("span", { className: "row-desc", text: localized(command.summary) }),
  ]);
}

function section(title: string, commands: readonly CommandMeta[], back: "key" | "all"): HTMLElement {
  return el("section", { className: "help-group" }, [
    el("h3", { className: "group-title", text: title }),
    el("ul", { className: "rows" }, commands.map((command) => commandRow(command, back))),
  ]);
}

function keyView(data: HelpMeta): HTMLElement[] {
  const byId = new Map(data.commands.map((command) => [command.id, command]));
  const groups = data.help.key.map((group) => section(localized(group.title), group.ids.flatMap((id) => byId.get(id) ?? []), "key"));
  return [...groups, el("div", { className: "set-actions" }, [button(t("helpAll"), () => show({ kind: "all" }), "btn")])];
}

function allView(data: HelpMeta): HTMLElement[] {
  const groups = data.help.groups.map((group) => section(localized(group.title), data.commands.filter((command) => command.group === group.id), "all"));
  return [...groups, el("div", { className: "set-actions" }, [button(t("helpShort"), () => show({ kind: "key" }), "btn")])];
}

function detailNode(command: CommandMeta, back: "key" | "all"): HTMLElement[] {
  const group = meta?.help.groups.find((item) => item.id === command.group);
  const web = t(WEB_KIND_KEYS[command.web] ?? "helpWebAction");
  return [
    el("h3", { className: "group-title", text: primaryName(command) }),
    el("p", { className: "group-note", text: localized(command.summary) }),
    el("dl", { className: "keys" }, [
      el("dt", { text: t("helpNames") }), el("dd", null, command.names[lang()].map((name) => el("code", { className: "help-alias", text: name }))),
      el("dt", { text: t("helpGroup") }), el("dd", { text: localized(group?.title) }),
      el("dt", { text: t("helpInPanel") }), el("dd", { text: command.webReason !== undefined ? `${web} ${localized(command.webReason)}` : web }),
    ]),
    el("div", { className: "set-actions" }, [button(t("helpBack"), () => show({ kind: back }), "btn")]),
  ];
}

function render(): void {
  const list = part("help-commands");
  const detail = part("help-detail");
  if (meta === undefined) return void list.replaceChildren(...(failed ? [el("p", { className: "group-note", text: t("helpNoCommands") })] : []));
  const current = view;
  const command = current.kind === "detail" ? meta.commands.find((item) => item.id === current.id) : undefined;
  detail.hidden = command === undefined;
  list.hidden = command !== undefined;
  if (command !== undefined && current.kind === "detail") return void detail.replaceChildren(...detailNode(command, current.back));
  list.replaceChildren(...(current.kind === "all" ? allView(meta) : keyView(meta)));
}

function show(next: View): void {
  view = next;
  render();
  const target = next.kind === "detail" ? part("help-detail") : part("help-commands");
  target.querySelector<HTMLButtonElement>("button")?.focus();
}

async function loadMeta(): Promise<void> {
  if (meta !== undefined) return;
  const result = await planeGet("/app/api/meta", adminChecks.helpMeta);
  if (result.ok) meta = result.data;
  failed = !result.ok;
  render();
}

export function openHelp(): void {
  view = { kind: "key" };
  render();
  // a2#12: help opens on the first steps; the command reference waits folded until it is asked for.
  const fold = document.getElementById("help-fold");
  if (fold instanceof HTMLDetailsElement) fold.open = false;
  if (!dialog().open) dialog().showModal();
  // S8-R2-06: start on the title, not on the first link (an Enter there would open the external docs).
  document.getElementById("help-title")?.focus();
  void loadMeta();
}

export function initHelp(): void {
  document.getElementById("help-docs")?.setAttribute("href", DOCS_URL);
  document.addEventListener("keydown", (event) => {
    if (event.key !== "?" || event.ctrlKey || event.metaKey || event.altKey || typing(event.target)) return;
    if (document.querySelector("dialog[open]") !== null) return;
    event.preventDefault();
    openHelp();
  });
  document.getElementById("help-close")?.addEventListener("click", () => dialog().close());
  document.getElementById("help-open")?.addEventListener("click", openHelp);
  onLangChange(() => {
    if (dialog().open) render();
  });
}
