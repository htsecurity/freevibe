import type { Localized } from "../../catalog/schema.js";
import { joinSafe, ui, uiFormat, type SafeText } from "../../lib/safe-text.js";
import { dotted, heading, indented, label, localized, unreachable, type ViewContext } from "./format.js";
import { usageFootnote } from "./usage-panel.js";

/**
 * `/ayuda` (spec §9): commands grouped (Trabajo, IA gratis, Uso, Sesión, App), keys, modes, and what
 * `*`, `~` and `?` mean. `/ayuda <cmd>` shows one command; `/ayuda uso` the usage legend (rule 3).
 * The table holds only the summaries shown here; S15's slash.ts owns dispatch.
 */

type HelpGroup = "work" | "free-ai" | "usage" | "session" | "app";

interface HelpEntry {
  readonly group: HelpGroup;
  /** Spanish name first, then English aliases (§9). */
  readonly names: readonly string[];
  readonly summary: Localized;
}

export const HELP_COMMANDS: readonly HelpEntry[] = [
  { group: "work", names: ["/modo", "/mode"], summary: { en: "Ask, Auto-edit or Plan only (⇧Tab cycles)", es: "Preguntar, Editar sin preguntar o Solo plan (⇧Tab cambia)" } },
  { group: "work", names: ["/permisos", "/permissions"], summary: { en: "List and revoke this session's grants", es: "Ver y quitar los permisos de esta sesión" } },
  { group: "work", names: ["/deshacer", "/undo"], summary: { en: "Restore the files of the last turn (not what commands did)", es: "Devolver los archivos del último turno (no deshace lo que hicieron los comandos)" } },
  { group: "work", names: ["/diff", "/cambios"], summary: { en: "Files changed this session", es: "Archivos cambiados en esta sesión" } },
  { group: "work", names: ["/salida", "/output"], summary: { en: "Full output of the last command", es: "Salida completa del último comando" } },
  { group: "work", names: ["/init"], summary: { en: "Write AGENTS.md for this project", es: "Escribir AGENTS.md para este proyecto" } },
  { group: "free-ai", names: ["/claves", "/keys"], summary: { en: "Add or remove free AI keys", es: "Añadir o quitar claves de IA gratis" } },
  { group: "free-ai", names: ["/setup", "/inicio"], summary: { en: "Provider wizard and Ollama detection", es: "Asistente de proveedores y detección de Ollama" } },
  { group: "free-ai", names: ["/modelo", "/model"], summary: { en: "Choose the model or route", es: "Elegir el modelo o la ruta" } },
  { group: "free-ai", names: ["/privado", "/private"], summary: { en: "Only your local model works with tools", es: "Solo tu modelo local trabaja con herramientas" } },
  { group: "free-ai", names: ["/local"], summary: { en: "Use Ollama on this computer", es: "Usar Ollama en este ordenador" } },
  { group: "free-ai", names: ["/pensar", "/think"], summary: { en: "Local thinking on or off", es: "Pensamiento local sí o no" } },
  { group: "free-ai", names: ["/herramientas", "/tools"], summary: { en: "Catalog of free tools", es: "Catálogo de herramientas gratis" } },
  { group: "free-ai", names: ["/configurar", "/configure", "/conectar"], summary: { en: "Connect another tool to freevibe", es: "Conectar otra herramienta a freevibe" } },
  { group: "usage", names: ["/uso", "/usage"], summary: { en: "Usage and limits of every provider", es: "Consumo y límites de cada proveedor" } },
  { group: "usage", names: ["/probar", "/test"], summary: { en: "Test each provider (1 request each)", es: "Probar cada proveedor (1 petición cada uno)" } },
  { group: "session", names: ["/nuevo", "/new", "/clear", "/limpiar"], summary: { en: "New session in this folder", es: "Sesión nueva en esta carpeta" } },
  { group: "session", names: ["/reanudar", "/resume"], summary: { en: "Resume an earlier session", es: "Seguir una sesión anterior" } },
  { group: "session", names: ["/contexto", "/context"], summary: { en: "What fills the context", es: "Qué ocupa el contexto" } },
  { group: "session", names: ["/compactar", "/compact"], summary: { en: "Summarise the conversation (1 request)", es: "Resumir la conversación (1 petición)" } },
  { group: "app", names: ["/estado", "/status"], summary: { en: "Gateway, folder, mode and session", es: "Gateway, carpeta, modo y sesión" } },
  { group: "app", names: ["/ajustes", "/settings"], summary: { en: "Default mode, step cap, interface, language", es: "Modo por defecto, límite de pasos, interfaz, idioma" } },
  { group: "app", names: ["/ide", "/editor"], summary: { en: "Set up your editor", es: "Configurar tu editor" } },
  { group: "app", names: ["/gateway"], summary: { en: "Background gateway on port 4141", es: "Gateway de fondo en el puerto 4141" } },
  { group: "app", names: ["/doctor", "/revisar"], summary: { en: "Check the installation", es: "Revisar la instalación" } },
  { group: "app", names: ["/actualizar", "/update"], summary: { en: "Update the catalog", es: "Actualizar el catálogo" } },
  { group: "app", names: ["/idioma", "/lang"], summary: { en: "es or en", es: "es o en" } },
  { group: "app", names: ["/ayuda", "/help", "/?"], summary: { en: "This help; /help <command> for one", es: "Esta ayuda; /ayuda <comando> para uno" } },
  { group: "app", names: ["/salir", "/exit", "/quit"], summary: { en: "Quit", es: "Salir" } },
];

function groupTitle(group: HelpGroup): SafeText {
  switch (group) {
    case "work":
      return ui({ en: "Work", es: "Trabajo" });
    case "free-ai":
      return ui({ en: "Free AI", es: "IA gratis" });
    case "usage":
      return ui({ en: "Usage", es: "Uso" });
    case "session":
      return ui({ en: "Session", es: "Sesión" });
    case "app":
      return ui({ en: "App", es: "App" });
    default:
      return unreachable(group);
  }
}

const GROUPS: readonly HelpGroup[] = ["work", "free-ai", "usage", "session", "app"];

function entryLine(entry: HelpEntry, ctx: ViewContext): SafeText[] {
  const [name, ...aliases] = entry.names.map((alias) => label(alias, 20));
  const head = aliases.length > 0 ? joinSafe([ctx.theme.style.bold(name ?? ui({ en: "", es: "" })), ctx.theme.style.dim(joinSafe([ui({ en: " (", es: " (" }), joinSafe(aliases, ui({ en: ", ", es: ", " })), ui({ en: ")", es: ")" })]))]) : ctx.theme.style.bold(name ?? ui({ en: "", es: "" }));
  return indented(joinSafe([head, ui({ en: "  ", es: "  " }), localized(entry.summary)]), ctx, ui({ en: "     ", es: "     " }));
}

function keysAndModes(ctx: ViewContext): SafeText[] {
  return [
    ...indented(ctx.theme.style.bold(ui({ en: "Keys", es: "Teclas" })), ctx),
    ...indented(ui({ en: "Enter send · Alt+Enter or Ctrl+J new line · Esc interrupt · Ctrl+C clear, twice quits · ⇧Tab mode · Tab complete /command and @file · !command runs your own command", es: "Enter enviar · Alt+Enter o Ctrl+J nueva línea · Esc interrumpir · Ctrl+C borrar, dos veces sale · ⇧Tab modo · Tab completa /comando y @archivo · !comando ejecuta tu propio comando" }), ctx, ui({ en: "     ", es: "     " })),
    ...indented(ctx.theme.style.bold(ui({ en: "Modes", es: "Modos" })), ctx),
    ...indented(ui({ en: "Ask: asks before changing files or running commands · Auto-edit: changes files without asking, still asks for commands · Plan only: reads, changes nothing", es: "Preguntar: pide permiso antes de cambiar archivos o ejecutar comandos · Editar sin preguntar: cambia archivos sin preguntar, los comandos siguen preguntando · Solo plan: lee, no cambia nada" }), ctx, ui({ en: "     ", es: "     " })),
  ];
}

export function helpLines(ctx: ViewContext): SafeText[] {
  const groups = GROUPS.flatMap((group) => [...indented(ctx.theme.style.bold(groupTitle(group)), ctx), ...HELP_COMMANDS.filter((entry) => entry.group === group).flatMap((entry) => entryLine(entry, ctx))]);
  return [...heading(ui({ en: "Help", es: "Ayuda" }), ctx), ...groups, ...keysAndModes(ctx), ...usageLegend(ctx)];
}

/** `/ayuda uso`: what the marks mean (rule 3: the footnote is always in /uso and here). */
export function usageLegend(ctx: ViewContext): SafeText[] {
  return [
    ...indented(ctx.theme.style.bold(ui({ en: "Usage numbers", es: "Cifras de uso" })), ctx),
    ...usageFootnote(ctx),
    ...indented(ui({ en: "X/Y only when the limit is live or officially published; “N left” only when the provider says so; resets name their source.", es: "X/Y solo cuando el límite es en vivo o está publicado oficialmente; «quedan N» solo cuando lo dice el proveedor; cada reinicio dice de dónde sale." }), ctx),
  ];
}

/** `/ayuda <cmd>`: one command, found by any of its names. */
export function helpDetailLines(name: string, ctx: ViewContext): SafeText[] {
  const wanted = name.startsWith("/") ? name.toLowerCase() : `/${name.toLowerCase()}`;
  if (wanted === "/uso" || wanted === "/usage") {
    const entry = HELP_COMMANDS.find((item) => item.names.includes(wanted));
    return [...(entry ? entryLine(entry, ctx) : []), ...usageLegend(ctx)];
  }
  const entry = HELP_COMMANDS.find((item) => item.names.includes(wanted));
  if (!entry) return indented(uiFormat({ en: "There is no {c} command. /help lists them all.", es: "No existe el comando {c}. /ayuda los muestra todos." }, { c: label(wanted, 40) }), ctx);
  return [...indented(dotted([groupTitle(entry.group)]), ctx), ...entryLine(entry, ctx)];
}
