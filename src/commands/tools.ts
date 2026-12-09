import type { Catalog, Localized, Tool, ToolCategory } from "../catalog/schema.js";
import { loadCatalog } from "../catalog/load.js";
import { isExtensionKey } from "../configure/ide/extensions.js";
import { findTarget } from "../configure/registry.js";
import type { TargetKind } from "../configure/types.js";
import { tr } from "../lib/lang.js";
import { c, out, table } from "../lib/term.js";
import { byRank } from "../providers/readiness.js";
import { flagBool, type Command } from "./types.js";

const MAX_CELL = 60;

export const TOOL_GROUPS = ["apis", "agents", "ides", "extensions", "builders", "local", "hosting", "models"] as const;
export type ToolGroup = (typeof TOOL_GROUPS)[number];

const TOOL_CATEGORY: Readonly<Partial<Record<ToolGroup, ToolCategory>>> = {
  agents: "agent-cli",
  ides: "ide",
  extensions: "extension",
  builders: "app-builder",
  local: "local-runtime",
};

const GROUP_LABEL: Readonly<Record<ToolGroup, Localized>> = {
  apis: { en: "Free AI APIs", es: "APIs de IA gratis" },
  agents: { en: "Coding agents (terminal)", es: "Agentes de código (terminal)" },
  ides: { en: "Editors / IDEs", es: "Editores / IDEs" },
  extensions: { en: "Editor extensions", es: "Extensiones de editor" },
  builders: { en: "App builders", es: "Creadores de apps" },
  local: { en: "Run AI on your computer", es: "IA en tu ordenador" },
  hosting: { en: "Free hosting & services", es: "Hosting y servicios gratis" },
  models: { en: "Local models (Ollama)", es: "Modelos locales (Ollama)" },
};

/** The title of a catalog tool category, in the words of `freevibe tools` (the web's Herramientas too). */
export function toolCategoryLabel(category: ToolCategory): Localized {
  const group = TOOL_GROUPS.find((item) => TOOL_CATEGORY[item] === category);
  return group !== undefined ? GROUP_LABEL[group] : { en: category, es: category };
}

export function isToolGroup(value: string): value is ToolGroup {
  return (TOOL_GROUPS as readonly string[]).includes(value);
}

/** The catalog items behind each group, in display order. */
export function groupItems(catalog: Catalog, group: ToolGroup): readonly { name: string }[] {
  if (group === "apis") return byRank(catalog.providers);
  if (group === "hosting") return catalog.services;
  if (group === "models") return [...catalog.localModels].sort((a, b) => a.minMemoryGb - b.minMemoryGb);
  const category = TOOL_CATEGORY[group];
  return catalog.tools.filter((tool) => tool.category === category);
}

function clip(text: string): string {
  return text.length > MAX_CELL ? `${text.slice(0, MAX_CELL - 1)}…` : text;
}

const yes = (): string => c.green("✓");

const CONFIDENCE: Readonly<Record<"high" | "medium" | "low", Localized>> = {
  high: { en: "high", es: "alta" },
  medium: { en: "medium", es: "media" },
  low: { en: "low", es: "baja" },
};

/** "card", "phone?", "card, phone" or a green "no" for the providers table. */
export function cardPhoneLabel(card: Requirement, phone: Requirement): string {
  const part = (value: Requirement, label: Localized): string | undefined =>
    value === "yes" ? tr(label) : value === "unknown" ? `${tr(label)}?` : undefined;
  const parts = [part(card, { en: "card", es: "tarjeta" }), part(phone, { en: "phone", es: "teléfono" })].filter((item): item is string => item !== undefined);
  return parts.length > 0 ? c.yellow(parts.join(", ")) : c.green("no");
}

type Requirement = "yes" | "no" | "unknown";

function cardLabel(value: Requirement): string {
  if (value === "yes") return c.yellow(tr({ en: "yes", es: "sí" }));
  if (value === "no") return c.green("no");
  return c.gray("?");
}

function groupRows(catalog: Catalog, group: ToolGroup): string[][] {
  const head = (cells: readonly Localized[]): string[] => cells.map((cell) => c.gray(tr(cell)));
  if (group === "apis") {
    return [
      head([{ en: "Provider", es: "Proveedor" }, { en: "What you get", es: "Qué ofrece" }, { en: "Card/phone", es: "Tarjeta/tel." }, { en: "Confidence", es: "Fiabilidad" }]),
      ...byRank(catalog.providers).map((provider) => [
        c.bold(provider.name),
        clip(tr(provider.summary)),
        cardPhoneLabel(provider.requiresCard, provider.requiresPhone),
        c.gray(tr(CONFIDENCE[provider.confidence])),
      ]),
    ];
  }
  if (group === "hosting") {
    return [
      head([{ en: "Service", es: "Servicio" }, { en: "Type", es: "Tipo" }, { en: "Free tier", es: "Gratis" }, { en: "Card", es: "Tarjeta" }, { en: "URL", es: "URL" }]),
      ...catalog.services.map((service) => [c.bold(service.name), c.gray(service.category), clip(tr(service.free)), cardLabel(service.requiresCard), c.cyan(service.url)]),
    ];
  }
  if (group === "models") {
    return [
      head([{ en: "Model", es: "Modelo" }, { en: "Ollama id", es: "Id en Ollama" }, { en: "RAM", es: "RAM" }, { en: "Download", es: "Descarga" }, { en: "Best for", es: "Ideal para" }]),
      ...[...catalog.localModels]
        .sort((a, b) => a.minMemoryGb - b.minMemoryGb)
        .map((model) => [c.bold(model.name), model.id, `${model.minMemoryGb} GB`, model.downloadGb ? `${model.downloadGb} GB` : "", clip(tr(model.bestFor))]),
    ];
  }
  const category = TOOL_CATEGORY[group];
  return [
    head([{ en: "Name", es: "Nombre" }, { en: "What is free", es: "Qué es gratis" }, { en: "BYOK", es: "BYOK" }, { en: "URL", es: "URL" }]),
    ...catalog.tools
      .filter((tool) => tool.category === category)
      .map((tool) => [c.bold(tool.name), clip(tr(tool.free)), tool.byok ? yes() : "", c.cyan(tool.url)]),
  ];
}

/** True when `freevibe configure <id>` sets up this very product, not a sibling (the `kilo` target is the Kilo CLI, not the extension). */
function targetMatches(tool: Tool, kind: TargetKind): boolean {
  return tool.category !== "extension" || kind === "extension";
}

/** `freevibe configure <id>` ids for the BYOK tools that have a real configure target (not an "unsupported" one). */
export function configurableToolIds(tools: readonly Tool[]): string[] {
  return tools.flatMap((tool) => {
    if (!tool.byok) return [];
    const id = tool.configurator ?? tool.id;
    const target = findTarget(id);
    return target !== undefined && target.mode !== "unsupported" && targetMatches(tool, target.kind) ? [id] : [];
  });
}

/** BYOK editor extensions without a matching configure target that `freevibe ide --extension <key>` sets up. */
export function ideExtensionIds(tools: readonly Tool[]): string[] {
  const configurable = new Set(configurableToolIds(tools));
  return tools
    .filter((tool) => tool.byok && tool.category === "extension" && isExtensionKey(tool.id) && !configurable.has(tool.configurator ?? tool.id))
    .map((tool) => tool.id);
}

/** The line under a tools table: how freevibe can power the BYOK tools of this category, if any. */
export function byokHint(catalog: { tools: readonly Tool[] }, category: ToolCategory | undefined): string | undefined {
  const tools = catalog.tools.filter((tool) => tool.category === category);
  const byok = tools.filter((tool) => tool.byok).length;
  if (byok === 0) return undefined;
  const ids = configurableToolIds(tools);
  const extensions = ideExtensionIds(tools);
  if (ids.length === 0 && extensions.length === 0) {
    return tr({
      en: "BYOK ✓: it accepts your own endpoint, so freevibe can power it. Get the URL and key with: freevibe configure env",
      es: "BYOK ✓: acepta tu propio endpoint, así que freevibe puede alimentarlo. Saca la URL y la clave con: freevibe configure env",
    });
  }
  const clauses: Localized[] = [
    ...(ids.length > 0 ? [{ en: `Ready-made setup: freevibe configure <tool> (${ids.join(", ")})`, es: `Configuración lista: freevibe configure <herramienta> (${ids.join(", ")})` }] : []),
    ...extensions.map((key) => {
      const name = tools.find((tool) => tool.id === key)?.name ?? key;
      return { en: `${name}: freevibe ide --extension ${key}`, es: `${name}: freevibe ide --extension ${key}` };
    }),
    ...(byok > ids.length + extensions.length ? [{ en: "for the rest: freevibe configure env", es: "para el resto: freevibe configure env" }] : []),
  ];
  return tr({
    en: `BYOK ✓: it accepts your own endpoint, so freevibe can power it. ${clauses.map((clause) => clause.en).join("; ")}.`,
    es: `BYOK ✓: acepta tu propio endpoint, así que freevibe puede alimentarlo. ${clauses.map((clause) => clause.es).join("; ")}.`,
  });
}

function printOverview(catalog: Catalog): void {
  out.title(tr({ en: "Free tools catalog", es: "Catálogo de herramientas gratis" }));
  const rows = TOOL_GROUPS.map((group) => {
    const items = groupItems(catalog, group);
    const example = items[0]?.name ?? "";
    return [c.cyan(group), tr(GROUP_LABEL[group]), String(items.length), c.gray(example ? tr({ en: `e.g. ${example}`, es: `p. ej. ${example}` }) : "")];
  });
  out.line(table(rows));
  out.line();
  out.hint(tr({ en: "See one list: freevibe tools <category>  (add --json for all the details)", es: "Ver una lista: freevibe tools <categoría>  (añade --json para ver todos los detalles)" }));
  out.hint(tr({ en: `Catalog checked on ${catalog.verifiedAt}. Refresh it with: freevibe update`, es: `Catálogo revisado el ${catalog.verifiedAt}. Actualízalo con: freevibe update` }));
}

function printGroup(catalog: Catalog, group: ToolGroup): void {
  out.title(tr(GROUP_LABEL[group]));
  const rows = groupRows(catalog, group);
  if (rows.length <= 1) {
    out.info(tr({ en: "Nothing in this category yet.", es: "Aún no hay nada en esta categoría." }));
    return;
  }
  out.line(table(rows));
  out.line();
  const hint = byokHint(catalog, TOOL_CATEGORY[group]);
  if (hint) out.hint(hint);
  if (group === "apis") out.hint(tr({ en: "Set them up with: freevibe setup", es: "Configúralas con: freevibe setup" }));
}

async function runTools(group: string | undefined, json: boolean): Promise<number> {
  if (group !== undefined && !isToolGroup(group)) {
    out.error(tr({ en: `unknown category "${group}".`, es: `categoría desconocida "${group}".` }));
    out.hint(`${tr({ en: "Categories:", es: "Categorías:" })} ${TOOL_GROUPS.join(", ")}`);
    return 2;
  }
  const catalog = await loadCatalog();
  if (json) {
    const payload = group ? groupItems(catalog, group) : Object.fromEntries(TOOL_GROUPS.map((name) => [name, groupItems(catalog, name)]));
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
    return 0;
  }
  if (group) printGroup(catalog, group);
  else printOverview(catalog);
  return 0;
}

export const toolsCommand: Command = {
  name: "tools",
  summary: { en: "Browse the catalog of free tools", es: "Explora el catálogo de herramientas gratis" },
  usage: `freevibe tools [${TOOL_GROUPS.join("|")}] [--json]`,
  run: async ({ args, flags }) => runTools(args[0], flagBool(flags, "json")),
};
