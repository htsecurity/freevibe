/**
 * The model lists of Chat rápido (composer select and the top-bar menu that mirrors it) and Comparar's
 * three pickers, filled from the status (P102, P103). Ported from the dashboard.
 */
import { byId, el, iconSpan } from "../dom.js";
import { onLangChange, t } from "../i18n.js";
import { modelOptions, preferredDefault } from "../status-model.js";
import { onStatus, statusState } from "../status.js";
import { closestFrom } from "../dom.js";
import { refreshIdlePanes } from "./compare-panes.js";
let pendingModel = "";
let lastKey = "";
const mainSelect = () => byId("model", HTMLSelectElement);
const comparePickers = () => ["cmp-0", "cmp-1", "cmp-2"].map((id) => byId(id, HTMLSelectElement));
function fillSelect(select, options, allowNone) {
    const previous = select.value;
    const groups = [];
    if (allowNone)
        groups.push(el("option", { value: "", text: t("noneOption") }));
    if (options.aliases.length)
        groups.push(el("optgroup", { label: t("groupAliases") }, options.aliases.map((id) => el("option", { value: id, text: canAttach(id) ? id + " · " + t("imagesMode") : id }))));
    if (options.direct.length)
        groups.push(el("optgroup", { label: t("groupDirect") }, options.direct.map((id) => el("option", { value: id, text: canAttach(id) ? id + " · " + t("imagesMode") : id }))));
    if (!options.aliases.length && !options.direct.length && !allowNone)
        groups.push(el("option", { value: "", text: t("noModels") }));
    select.replaceChildren(...groups);
    const all = [...options.aliases, ...options.direct];
    if (previous && (all.includes(previous) || (allowNone && previous === "")))
        select.value = previous;
    return all;
}
const listeners = new Set();
export function onModelChange(run) { listeners.add(run); }
export function canAttach(model) {
    const s = statusState().status;
    return !!s?.imageModels?.includes(model) && s.models.includes(model) && !s.routes.some(route => route.alias === model) && !model.startsWith("freevibe/");
}
export function syncModelButton() {
    byId("model-btn-text", HTMLElement).textContent = mainSelect().value || t("noModels");
    for (const changed of listeners)
        changed();
}
function render(force) {
    const options = modelOptions(statusState().status);
    const key = JSON.stringify([options, statusState().status?.imageModels]);
    if (!force && key === lastKey)
        return;
    lastKey = key;
    const main = mainSelect();
    const hadValue = Boolean(main.value);
    const all = fillSelect(main, options, false);
    if (!hadValue || !all.includes(main.value))
        main.value = preferredDefault(all);
    if (pendingModel && all.includes(pendingModel)) {
        main.value = pendingModel;
        pendingModel = "";
    }
    const [first, second, third] = comparePickers();
    if (!first || !second || !third)
        return;
    const fresh = [first, second, third].map((select) => !select.dataset.touched);
    fillSelect(first, options, false);
    fillSelect(second, options, false);
    fillSelect(third, options, true);
    if (fresh[0] || !all.includes(first.value))
        first.value = preferredDefault(all);
    if (fresh[1] || !all.includes(second.value))
        second.value = all.find((id) => id !== first.value) ?? first.value;
    if (fresh[2])
        third.value = "";
    syncModelButton();
    refreshIdlePanes();
}
/** Picks `value` for Chat rápido; before the first status it waits for the real list. */
export function setModel(value) {
    const select = mainSelect();
    if (![...select.options].some((option) => option.value === value)) {
        // Once the list is known, a model missing from it is gone: keep the current choice.
        pendingModel = statusState().status ? "" : value;
        return;
    }
    pendingModel = "";
    select.value = value;
    syncModelButton();
}
export function currentModel() {
    return mainSelect().value;
}
/* ---------- top-bar model menu (mirrors the composer's native select) ---------- */
const menu = () => byId("model-menu", HTMLElement);
const menuButton = () => byId("model-btn", HTMLButtonElement);
const menuItems = () => [...menu().querySelectorAll(".menu-item")];
function buildMenu() {
    const options = modelOptions(statusState().status);
    const current = mainSelect().value;
    const item = (id) => el("button", { type: "button", className: "menu-item", role: "menuitemradio", "aria-checked": String(id === current), tabindex: "-1", dataset: { model: id } }, [iconSpan("check"), el("span", { text: id })]);
    const group = (label, ids) => ids.length ? el("div", { role: "group", "aria-label": label }, [el("p", { className: "menu-label", "aria-hidden": "true", text: label }), ...ids.map(item)]) : null;
    menu().replaceChildren(...[group(t("groupAliases"), options.aliases), group(t("groupDirect"), options.direct)].filter((node) => node !== null));
}
function openMenu() {
    buildMenu();
    menu().hidden = false;
    menuButton().setAttribute("aria-expanded", "true");
    const items = menuItems();
    (items.find((node) => node.getAttribute("aria-checked") === "true") ?? items[0])?.focus();
}
export function closeModelMenu(restoreFocus) {
    if (menu().hidden)
        return false;
    menu().hidden = true;
    menuButton().setAttribute("aria-expanded", "false");
    if (restoreFocus)
        menuButton().focus();
    return true;
}
function menuKeys(event) {
    const items = menuItems();
    const index = items.indexOf(document.activeElement);
    const focusAt = (next) => items[(next + items.length) % items.length]?.focus();
    if (event.key === "ArrowDown")
        focusAt(index + 1);
    else if (event.key === "ArrowUp")
        focusAt(index - 1);
    else if (event.key === "Home")
        focusAt(0);
    else if (event.key === "End")
        focusAt(items.length - 1);
    else if (event.key === "Escape")
        closeModelMenu(true);
    else if (event.key === "Tab") {
        closeModelMenu(false);
        return;
    }
    else
        return;
    event.preventDefault();
}
export function setPickersDisabled(disabled) {
    for (const select of [mainSelect(), ...comparePickers()])
        select.disabled = disabled;
    menuButton().disabled = disabled;
    if (disabled)
        closeModelMenu(false);
}
export function initModels() {
    mainSelect().addEventListener("change", () => {
        pendingModel = "";
        syncModelButton();
    });
    for (const select of comparePickers()) {
        select.addEventListener("change", () => {
            select.dataset.touched = "1";
            refreshIdlePanes(true);
        });
    }
    menuButton().addEventListener("click", () => {
        if (menu().hidden)
            openMenu();
        else
            closeModelMenu(true);
    });
    menu().addEventListener("click", (event) => {
        const item = closestFrom(event.target, ".menu-item");
        if (!item)
            return;
        setModel(item.dataset.model ?? "");
        closeModelMenu(true);
    });
    menu().addEventListener("keydown", menuKeys);
    document.addEventListener("click", (event) => {
        if (event.target instanceof Node && !byId("model-wrap", HTMLElement).contains(event.target))
            closeModelMenu(false);
    });
    onStatus(() => render(false));
    onLangChange(() => render(true));
    render(true);
}
