import { planeGet } from "../api.js";
import { adminChecks } from "../admin-checks.js";
import { el } from "../dom.js";
import { lang, localized, onLangChange, t } from "../i18n.js";
/** Set at runtime: the shell loads nothing from, and names no, other host (SC-7). */
const DOCS_URL = "https://github.com/htsecurity/freevibe#readme";
const WEB_KIND_KEYS = { action: "helpWebAction", panel: "helpWebPanel", card: "helpWebCard", "terminal-only": "helpWebTerminal" };
let meta;
let failed = false;
let view = { kind: "key" };
const dialog = () => document.getElementById("help-dialog");
const part = (id) => document.getElementById(id);
const primaryName = (command) => command.names[lang()][0] ?? command.id;
function typing(target) {
    if (!(target instanceof HTMLElement))
        return false;
    return target.isContentEditable || target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement;
}
function button(text, onClick, className = "btn btn-ghost") {
    const node = el("button", { type: "button", className, text });
    node.addEventListener("click", onClick);
    return node;
}
function commandRow(command, back) {
    return el("li", { className: "row help-cmd" }, [
        button(primaryName(command), () => show({ kind: "detail", id: command.id, back }), "btn btn-ghost help-name"),
        el("span", { className: "row-desc", text: localized(command.summary) }),
    ]);
}
function section(title, commands, back) {
    return el("section", { className: "help-group" }, [
        el("h3", { className: "group-title", text: title }),
        el("ul", { className: "rows" }, commands.map((command) => commandRow(command, back))),
    ]);
}
function keyView(data) {
    const byId = new Map(data.commands.map((command) => [command.id, command]));
    const groups = data.help.key.map((group) => section(localized(group.title), group.ids.flatMap((id) => byId.get(id) ?? []), "key"));
    return [...groups, el("div", { className: "set-actions" }, [button(t("helpAll"), () => show({ kind: "all" }), "btn")])];
}
function allView(data) {
    const groups = data.help.groups.map((group) => section(localized(group.title), data.commands.filter((command) => command.group === group.id), "all"));
    return [...groups, el("div", { className: "set-actions" }, [button(t("helpShort"), () => show({ kind: "key" }), "btn")])];
}
function detailNode(command, back) {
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
function render() {
    const list = part("help-commands");
    const detail = part("help-detail");
    if (meta === undefined)
        return void list.replaceChildren(...(failed ? [el("p", { className: "group-note", text: t("helpNoCommands") })] : []));
    const current = view;
    const command = current.kind === "detail" ? meta.commands.find((item) => item.id === current.id) : undefined;
    detail.hidden = command === undefined;
    list.hidden = command !== undefined;
    if (command !== undefined && current.kind === "detail")
        return void detail.replaceChildren(...detailNode(command, current.back));
    list.replaceChildren(...(current.kind === "all" ? allView(meta) : keyView(meta)));
}
function show(next) {
    view = next;
    render();
    const target = next.kind === "detail" ? part("help-detail") : part("help-commands");
    target.querySelector("button")?.focus();
}
async function loadMeta() {
    if (meta !== undefined)
        return;
    const result = await planeGet("/app/api/meta", adminChecks.helpMeta);
    if (result.ok)
        meta = result.data;
    failed = !result.ok;
    render();
}
export function openHelp() {
    view = { kind: "key" };
    render();
    // a2#12: help opens on the first steps; the command reference waits folded until it is asked for.
    const fold = document.getElementById("help-fold");
    if (fold instanceof HTMLDetailsElement)
        fold.open = false;
    if (!dialog().open)
        dialog().showModal();
    // S8-R2-06: start on the title, not on the first link (an Enter there would open the external docs).
    document.getElementById("help-title")?.focus();
    void loadMeta();
}
export function initHelp() {
    document.getElementById("help-docs")?.setAttribute("href", DOCS_URL);
    document.addEventListener("keydown", (event) => {
        if (event.key !== "?" || event.ctrlKey || event.metaKey || event.altKey || typing(event.target))
            return;
        if (document.querySelector("dialog[open]") !== null)
            return;
        event.preventDefault();
        openHelp();
    });
    document.getElementById("help-close")?.addEventListener("click", () => dialog().close());
    document.getElementById("help-open")?.addEventListener("click", openHelp);
    onLangChange(() => {
        if (dialog().open)
            render();
    });
}
