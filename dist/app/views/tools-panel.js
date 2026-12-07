import { joinSafe, ui, uiFormat } from "../../lib/safe-text.js";
import { count, dotted, label, localized, unreachable } from "./format.js";
/**
 * `/herramientas` (spec §9): the free-tools catalog in two steps, a group (from `TOOL_GROUPS`) then
 * its items (from `groupItems()`). Enter on an item configures it when it has a configurator,
 * otherwise opens its page. Catalog text is shown through safeLabel.
 */
export function groupName(group) {
    switch (group) {
        case "apis":
            return ui({ en: "Free AI APIs", es: "APIs de IA gratis" });
        case "agents":
            return ui({ en: "Coding agents (terminal)", es: "Agentes de código (terminal)" });
        case "ides":
            return ui({ en: "Editors / IDEs", es: "Editores / IDEs" });
        case "extensions":
            return ui({ en: "Editor extensions", es: "Extensiones de editor" });
        case "builders":
            return ui({ en: "App builders", es: "Creadores de apps" });
        case "local":
            return ui({ en: "Run AI on your computer", es: "IA en tu ordenador" });
        case "hosting":
            return ui({ en: "Free hosting & services", es: "Hosting y servicios gratis" });
        case "models":
            return ui({ en: "Local models (Ollama)", es: "Modelos locales (Ollama)" });
        default:
            return unreachable(group);
    }
}
export function toolGroupsPrompt(groups) {
    return {
        title: ui({ en: "Free tools", es: "Herramientas gratis" }),
        body: [ui({ en: "Everything here is free to start. Pick a group.", es: "Todo esto es gratis para empezar. Elige un grupo." })],
        options: groups.map((item) => ({ label: groupName(item.group), value: item.group, detail: uiFormat({ en: "{n} items", es: "{n} elementos" }, { n: count(item.items) }) })),
        initialIndex: 0,
        cancelValue: undefined,
        tone: "normal",
    };
}
function itemOption(item) {
    const action = item.configurator !== undefined ? ui({ en: "Enter: /configure", es: "Enter: /configurar" }) : item.url !== undefined ? ui({ en: "Enter: open the page", es: "Enter: abrir la página" }) : undefined;
    const value = item.configurator !== undefined ? { kind: "configure", id: item.configurator } : item.url !== undefined ? { kind: "open", url: item.url } : undefined;
    if (!value)
        return undefined;
    return { label: label(item.name), value, detail: dotted([item.note ? localized(item.note, 120) : undefined, action]) };
}
export function toolsPrompt(group, items, ctx) {
    const options = items.flatMap((item) => {
        const option = itemOption(item);
        return option ? [option] : [];
    });
    const listed = items.filter((item) => itemOption(item) === undefined).map((item) => label(item.name));
    const body = listed.length > 0 ? [joinSafe([ctx.theme.style.textMuted(ui({ en: "Also: ", es: "También: " })), joinSafe(listed, ui({ en: ", ", es: ", " }))])] : [];
    return {
        title: groupName(group),
        body,
        options,
        initialIndex: 0,
        cancelValue: { kind: "back" },
        tone: "normal",
        hint: ui({ en: "↑↓ Enter · Esc back", es: "↑↓ Enter · Esc volver" }),
    };
}
