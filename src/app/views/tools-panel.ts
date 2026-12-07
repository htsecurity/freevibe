import type { Localized } from "../../catalog/schema.js";
import type { ToolGroup } from "../../commands/tools.js";
import { joinSafe, ui, uiFormat, type SafeText } from "../../lib/safe-text.js";
import type { ChoiceOption, ChoicePrompt } from "../../tui/screen.js";
import { count, dotted, label, localized, unreachable, type ViewContext } from "./format.js";

/**
 * `/herramientas` (spec §9): the free-tools catalog in two steps, a group (from `TOOL_GROUPS`) then
 * its items (from `groupItems()`). Enter on an item configures it when it has a configurator,
 * otherwise opens its page. Catalog text is shown through safeLabel.
 */

export function groupName(group: ToolGroup): SafeText {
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

export function toolGroupsPrompt(groups: readonly { readonly group: ToolGroup; readonly items: number }[]): ChoicePrompt<ToolGroup | undefined> {
  return {
    title: ui({ en: "Free tools", es: "Herramientas gratis" }),
    body: [ui({ en: "Everything here is free to start. Pick a group.", es: "Todo esto es gratis para empezar. Elige un grupo." })],
    options: groups.map((item): ChoiceOption<ToolGroup | undefined> => ({ label: groupName(item.group), value: item.group, detail: uiFormat({ en: "{n} items", es: "{n} elementos" }, { n: count(item.items) }) })),
    initialIndex: 0,
    cancelValue: undefined,
    tone: "normal",
  };
}

export interface ToolItem {
  readonly id: string;
  readonly name: string;
  readonly url?: string;
  /** `/configurar <id>` exists. */
  readonly configurator?: string;
  /** What is free (catalog text). */
  readonly note?: Localized;
}

export type ToolChoice = { readonly kind: "configure"; readonly id: string } | { readonly kind: "open"; readonly url: string } | { readonly kind: "back" };

function itemOption(item: ToolItem): ChoiceOption<ToolChoice> | undefined {
  const action = item.configurator !== undefined ? ui({ en: "Enter: /configure", es: "Enter: /configurar" }) : item.url !== undefined ? ui({ en: "Enter: open the page", es: "Enter: abrir la página" }) : undefined;
  const value: ToolChoice | undefined = item.configurator !== undefined ? { kind: "configure", id: item.configurator } : item.url !== undefined ? { kind: "open", url: item.url } : undefined;
  if (!value) return undefined;
  return { label: label(item.name), value, detail: dotted([item.note ? localized(item.note, 120) : undefined, action]) };
}

export function toolsPrompt(group: ToolGroup, items: readonly ToolItem[], ctx: ViewContext): ChoicePrompt<ToolChoice> {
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
