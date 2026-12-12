import { AUTO_MODE_DETAIL } from "../../agent/service/copy.js";
import type { HelpCommandId } from "../../agent/service/parity.js";
import type { Localized } from "../../catalog/schema.js";
import type { PermissionMode } from "../../agent/types.js";
import { EMPTY_SAFE, joinSafe, ui, uiFormat, type SafeText } from "../../lib/safe-text.js";
import { getLang } from "../../lib/lang.js";
import { spaces } from "../../tui/theme.js";
import { textWidth } from "../../tui/width.js";
import { dotted, heading, indented, label, localized, type ViewContext } from "./format.js";
import { USAGE_FOOTNOTE, usageFootnote } from "./usage-panel.js";

type HelpGroup = "work" | "free-ai" | "usage" | "session" | "app";

export interface HelpEntry {
  /** Canonical name the command switch runs; every name below resolves to it. */
  readonly id: HelpCommandId;
  readonly group: HelpGroup;
  /** Names per interface language; the first one is shown. All of them are accepted in either language. */
  readonly names: { readonly es: readonly string[]; readonly en: readonly string[] };
  /** Quits, wipes, spends, restarts or changes a mode: never auto-picked from a typed prefix. */
  readonly risky?: true;
  readonly summary: Localized;
}

export const HELP_COMMANDS: readonly HelpEntry[] = [
  { group: "free-ai", id: "/apis", names: { es: ["/conectar", "/apis", "/conectar-api"], en: ["/connect", "/apis", "/login", "/api"] }, summary: { en: "Connect an AI provider: free, paid or your own server", es: "Conectar un proveedor de IA: gratis, de pago o tu servidor" } },
  { group: "free-ai", id: "/roles", names: { es: ["/roles", "/modelos-rol"], en: ["/roles"] }, summary: { en: "Assign models by role (architect, coder, advisor, subtasks)", es: "Asignar modelos por rol (arquitecto, programador, asesor, subtareas)" } },
  { group: "free-ai", id: "/plan-uso", names: { es: ["/plan-uso", "/plan"], en: ["/plan", "/plan-uso", "/strategy", "/optimize"] }, summary: { en: "Custom AI plan for your style & budget (e.g. /plan best quality < $20)", es: "Plan IA a medida según tu estilo y presupuesto (ej. /plan-uso toda la tarde < 20$)" } },
  { group: "free-ai", id: "/esfuerzo", names: { es: ["/esfuerzo"], en: ["/effort"] }, summary: { en: "How hard the AI thinks before it answers (low, medium, high, max)", es: "Cuánto razona la IA antes de responder (bajo, medio, alto, máx)" } },
  { group: "work", id: "/goal", names: { es: ["/objetivo", "/goal"], en: ["/goal"] }, summary: { en: "Set the objective and start (add /maxcost 20 to cap spend)", es: "Fija el objetivo y empieza (añade /presupuesto 20 para limitar el gasto)" } },
  { group: "work", id: "/maxcost", names: { es: ["/presupuesto", "/maxcost"], en: ["/maxcost"] }, summary: { en: "Spending limit in dollars: paid AI stops when it is reached", es: "Límite de gasto en dólares: la IA de pago para al alcanzarlo" } },
  { group: "free-ai", id: "/advisor", names: { es: ["/advisor"], en: ["/advisor"] }, summary: { en: "Configure or ask the fast Advisor model (e.g. Haiku)", es: "Configurar o consultar al Asesor rápido (ej. Haiku)" } },
  { group: "free-ai", id: "/subtareas", names: { es: ["/subtareas"], en: ["/subtasks"] }, summary: { en: "Toggle or inspect the subtask worker model", es: "Activar o ver el modelo de subtareas" } },
  { group: "free-ai", id: "/modelo", names: { es: ["/modelo", "/modelos", "/m"], en: ["/model", "/models", "/m"] }, summary: { en: "Choose which AI answers: free, paid or on your computer", es: "Elige qué IA responde: gratis, de pago o en tu ordenador" } },
  { group: "free-ai", id: "/local", names: { es: ["/local"], en: ["/local"] }, risky: true, summary: { en: "Use a private Ollama model on your computer", es: "Usar un modelo privado de Ollama en tu equipo" } },
  { group: "free-ai", id: "/privado", names: { es: ["/privado"], en: ["/private"] }, risky: true, summary: { en: "Private mode: your local model and providers that don't train on your data", es: "Modo privado: tu modelo local y proveedores que no entrenan con tus datos" } },
  { group: "free-ai", id: "/claves", names: { es: ["/claves"], en: ["/keys"] }, summary: { en: "Inspect or remove saved API keys", es: "Ver o quitar claves API guardadas" } },
  { group: "free-ai", id: "/setup", names: { es: ["/setup", "/inicio"], en: ["/setup"] }, risky: true, summary: { en: "Guided provider & Ollama setup wizard", es: "Asistente guiado de proveedores y Ollama" } },
  { group: "free-ai", id: "/pensar", names: { es: ["/pensar"], en: ["/think"] }, risky: true, summary: { en: "Toggle local reasoning mode", es: "Activar o desactivar pensamiento local" } },
  { group: "free-ai", id: "/herramientas", names: { es: ["/herramientas"], en: ["/tools"] }, summary: { en: "Browse free coding tools catalog", es: "Catálogo de herramientas gratis" } },
  { group: "free-ai", id: "/configurar", names: { es: ["/configurar"], en: ["/configure"] }, risky: true, summary: { en: "Wire another editor or CLI to freevibe", es: "Conectar otro editor o CLI a freevibe" } },
  { group: "work", id: "/sandbox", names: { es: ["/sandbox"], en: ["/sandbox"] }, summary: { en: "Run the AI in a safe box: it works on a copy, away from your files", es: "Ejecuta la IA en una caja segura: trabaja en una copia, lejos de tus archivos" } },
  { group: "work", id: "/modo", names: { es: ["/modo"], en: ["/mode"] }, risky: true, summary: { en: "Permission mode: Ask, Edit without asking or Plan only (Shift+Tab); the rest under More modes…", es: "Modo de permisos: Preguntar, Editar sin preguntar o Solo planear (Mayús+Tab); el resto en Más modos…" } },
  { group: "work", id: "/seguridad", names: { es: ["/seguridad"], en: ["/security"] }, summary: { en: "Is this session isolated? What can leave the computer", es: "¿Está aislada la sesión? Qué puede salir del ordenador" } },
  { group: "work", id: "/privacidad", names: { es: ["/privacidad"], en: ["/privacy"] }, summary: { en: "What each provider does with your data, and how to opt out", es: "Qué hace cada proveedor con tus datos y cómo evitarlo" } },
  { group: "work", id: "/loops", names: { es: ["/bucles", "/loops"], en: ["/loops"] }, summary: { en: "Loop-detector & Advisor auto-recovery status", es: "Estado del detector de bucles y Asesor automático" } },
  { group: "work", id: "/diff", names: { es: ["/diff", "/cambios"], en: ["/diff"] }, summary: { en: "Review files changed in this session", es: "Ver archivos cambiados en esta sesión" } },
  { group: "work", id: "/deshacer", names: { es: ["/deshacer"], en: ["/undo"] }, risky: true, summary: { en: "Restore files edited in the last turn", es: "Restaurar archivos editados en el último turno" } },
  { group: "work", id: "/salida", names: { es: ["/salida"], en: ["/output"] }, summary: { en: "Full output of the last command", es: "Salida completa del último comando" } },
  { group: "work", id: "/permisos", names: { es: ["/permisos"], en: ["/permissions"] }, summary: { en: "View or revoke command permissions", es: "Ver o revocar permisos de comandos" } },
  { group: "work", id: "/init", names: { es: ["/init"], en: ["/init"] }, risky: true, summary: { en: "Generate AGENTS.md for this project", es: "Generar AGENTS.md para este proyecto" } },
  { group: "work", id: "/pensamiento", names: { es: ["/pensamiento"], en: ["/thinking"] }, summary: { en: "Read the last thought (Ctrl+T); /thinking 2 for an older one", es: "Leer el último pensamiento (Ctrl+T); /pensamiento 2 para uno anterior" } },
  { group: "usage", id: "/estadisticas", names: { es: ["/estadisticas"], en: ["/stats"] }, summary: { en: "What this session has used: cost, tokens, speed and savings", es: "Lo que ha usado esta sesión: coste, tokens, velocidad y ahorro" } },
  { group: "usage", id: "/uso", names: { es: ["/uso"], en: ["/usage"] }, summary: { en: "Quotas, limits & reset times per provider", es: "Consumo, límites y reinicios por proveedor" } },
  { group: "usage", id: "/probar", names: { es: ["/probar"], en: ["/test"] }, risky: true, summary: { en: "Test every connected provider", es: "Probar cada proveedor conectado" } },
  { group: "session", id: "/nuevo", names: { es: ["/nuevo", "/limpiar"], en: ["/new", "/clear"] }, risky: true, summary: { en: "Start a fresh session", es: "Empezar una sesión nueva" } },
  { group: "session", id: "/reanudar", names: { es: ["/reanudar"], en: ["/resume"] }, risky: true, summary: { en: "Resume an earlier session", es: "Reanudar una sesión anterior" } },
  { group: "session", id: "/continuar", names: { es: ["/continuar"], en: ["/continue"] }, risky: true, summary: { en: "Continue the last session of this project", es: "Continuar la última sesión de este proyecto" } },
  { group: "session", id: "/compactar", names: { es: ["/compactar"], en: ["/compact"] }, risky: true, summary: { en: "Summarize the conversation to free the AI's memory", es: "Resume la conversación para liberar memoria de la IA" } },
  { group: "session", id: "/contexto", names: { es: ["/contexto"], en: ["/context"] }, summary: { en: "See what fills the AI's memory (its context)", es: "Ver qué ocupa la memoria de la IA (su contexto)" } },
  { group: "app", id: "/estado", names: { es: ["/estado"], en: ["/status"] }, summary: { en: "Gateway, folder, mode & VM status", es: "Estado del gateway, carpeta, modo y VM" } },
  { group: "app", id: "/ajustes", names: { es: ["/ajustes", "/config", "/preferencias"], en: ["/settings", "/config", "/preferences"] }, summary: { en: "Model, mode, language, colours, spend cap and Advanced", es: "Modelo, modo, idioma, colores, tope de gasto y Avanzado" } },
  { group: "app", id: "/ide", names: { es: ["/ide"], en: ["/ide", "/editor"] }, risky: true, summary: { en: "Install free AI extension in VS Code", es: "Instalar extensión gratis en VS Code" } },
  { group: "app", id: "/gateway", names: { es: ["/gateway"], en: ["/gateway"] }, risky: true, summary: { en: "Start or stop background gateway", es: "Iniciar o parar el gateway de fondo" } },
  { group: "app", id: "/doctor", names: { es: ["/doctor", "/revisar"], en: ["/doctor"] }, summary: { en: "System & Ollama health check", es: "Diagnóstico del sistema y Ollama" } },
  { group: "app", id: "/actualizar", names: { es: ["/actualizar"], en: ["/update"] }, risky: true, summary: { en: "Refresh free models catalog", es: "Actualizar catálogo de modelos" } },
  { group: "app", id: "/tema", names: { es: ["/tema"], en: ["/theme"] }, summary: { en: "Colours: dark, light, high contrast or none", es: "Colores: oscuro, claro, alto contraste o ninguno" } },
  { group: "app", id: "/idioma", names: { es: ["/idioma"], en: ["/lang"] }, risky: true, summary: { en: "Change the language: Español / English", es: "Cambiar el idioma: Español / English" } },
  { group: "app", id: "/ayuda", names: { es: ["/ayuda", "/?"], en: ["/help", "/?"] }, summary: { en: "Show commands (/help <cmd> for details)", es: "Mostrar comandos (/ayuda <cmd> para detalle)" } },
  { group: "app", id: "/salir", names: { es: ["/salir"], en: ["/exit", "/quit"] }, risky: true, summary: { en: "Quit freevibe", es: "Salir de freevibe" } },
];

/** The group titles of /ayuda todo (also the web's Ayuda, through /meta). */
export const HELP_GROUP_TITLES: Readonly<Record<HelpGroup, Localized>> = {
  work: { en: "Workspace & Sandbox", es: "Trabajo y Sandbox" },
  "free-ai": { en: "Models, Roles & APIs", es: "Modelos, Roles y APIs" },
  usage: { en: "Usage & Quotas", es: "Uso y Cuotas" },
  session: { en: "Session", es: "Sesión" },
  app: { en: "App & System", es: "App y Sistema" },
};

function groupTitle(group: HelpGroup): SafeText {
  return localized(HELP_GROUP_TITLES[group]);
}

export const HELP_GROUPS: readonly HelpGroup[] = ["free-ai", "work", "usage", "session", "app"];
const CMD_COL = 15;

/** Every accepted name of an entry, in both languages, without duplicates. */
export function allNames(entry: HelpEntry): readonly string[] {
  return [...new Set([entry.id, ...entry.names.es, ...entry.names.en])];
}

function primaryName(entry: HelpEntry): string {
  return entry.names[getLang()][0] ?? entry.id;
}

function commandLine(name: string, summary: Localized, ctx: ViewContext): SafeText[] {
  const shown = label(name, 20);
  const pad = spaces(Math.max(2, CMD_COL - textWidth(shown)));
  const line = joinSafe([ctx.theme.style.cyan(ctx.theme.style.bold(shown)), pad, localized(summary)]);
  return indented(line, ctx, ui({ en: "     ", es: "     " }));
}

function entryLine(entry: HelpEntry, ctx: ViewContext): SafeText[] {
  return commandLine(primaryName(entry), entry.summary, ctx);
}

/**
 * The basic commands: what a bare "/" offers (in this order) and what the short /ayuda lists. Every other
 * command still runs when typed and is listed in /ayuda todo. Kept apart from HELP_COMMANDS on purpose:
 * a new field inside those literals would stop the README kit from reading them.
 */
export const BASIC_COMMANDS: readonly HelpCommandId[] = ["/modelo", "/apis", "/modo", "/nuevo", "/reanudar", "/deshacer", "/ajustes", "/uso", "/privacidad", "/idioma", "/ayuda", "/salir"];

export function isBasicCommand(id: HelpCommandId): boolean {
  return BASIC_COMMANDS.includes(id);
}

/** The short /ayuda (also the web's Ayuda): the basic commands, by id, in three groups. "/apis" is shown as /conectar. */
export const KEY_GROUPS: readonly { readonly title: Localized; readonly ids: readonly HelpCommandId[] }[] = [
  { title: { en: "Get started", es: "Empezar" }, ids: ["/modelo", "/apis", "/modo", "/ajustes"] },
  { title: { en: "Your work", es: "Tu trabajo" }, ids: ["/nuevo", "/reanudar", "/deshacer"] },
  { title: { en: "More", es: "Más" }, ids: ["/uso", "/privacidad", "/idioma", "/ayuda", "/salir"] },
];
const ALL_WORDS: readonly string[] = ["todo", "todos", "all"];

/**
 * The short /ayuda's one pointer to /ayuda todo (a hint, not a command row): every other command, and what
 * Auto, Full and Accept all run unasked, instead of two paragraphs and a second pointer under twelve commands.
 */
function allCommandsLine(ctx: ViewContext): SafeText[] {
  return indented(ctx.theme.style.dim(ui({
    en: "Every command, and what the AI does without asking in each mode: /help all",
    es: "Todos los comandos y lo que la IA hace sin preguntar en cada modo: /ayuda todo",
  })), ctx);
}

function keyGroupLines(ctx: ViewContext): SafeText[] {
  return KEY_GROUPS.flatMap((group, index) => [
    EMPTY_SAFE,
    ...indented(ctx.theme.style.bold(localized(group.title)), ctx),
    ...group.ids.flatMap((id) => {
      const entry = HELP_COMMANDS.find((item) => item.id === id);
      return entry ? entryLine(entry, ctx) : [];
    }),
    ...(index === KEY_GROUPS.length - 1 ? allCommandsLine(ctx) : []),
  ]);
}

/** /modo picker and /ayuda: what Auto runs, and that outside the sandbox it asks once the AI wrote something. */
/** The Auto line of the mode picker and /ayuda: shared copy (agent/service/copy.ts), re-exported here. */
export { AUTO_MODE_DETAIL };

/** /modo picker and /ayuda: what Full runs unasked (the closed grammar, permissions/full-grammar.ts); everything else asks. */
export const FULL_MODE_DETAIL = {
  en: "This session only. Without asking it can read files, run any project script (npm run …, make …), deploy or publish too if they exist, and change files inside the project; git and everything else still ask. In PowerShell, everything asks; with a shell other than bash or /bin/sh in /settings, everything asks except look-ups such as ls or pwd, which no mode asks about",
  es: "Solo esta sesión. Sin preguntar puede leer archivos, ejecutar cualquier script del proyecto (npm run …, make …), también deploy o publish si existen, y cambiar archivos dentro del proyecto; git y todo lo demás siguen preguntando. En PowerShell, todo pregunta; con un shell que no sea bash ni /bin/sh en /ajustes, todo pregunta salvo consultas como ls o pwd, que no preguntan en ningún modo",
} as const;

/** Accept all (spec 2026-12-11): the /modo picker's line, the /ayuda todo rule and the web's Modo menu. */
export const ACCEPT_ALL_MODE_DETAIL = {
  en: "This session only, on your computer only. Without asking it runs any command (installs, network, git commit, scripts…), reads any public web page and changes files inside the project. Red commands still ask: deleting without a recycle bin (rm -rf), git push, publishing, sudo, downloading and running code, protected files (.env, keys, ~/.ssh, ~/.freevibe), wildcards, text fed to a shell (echo … | bash) and computed arguments ($FLAGS, $(…)), except for tools that only take files such as cp or ls. Files outside the project and secrets stay out of the AI's tools, and paid models still ask",
  es: "Solo esta sesión y solo en tu ordenador. Sin preguntar ejecuta cualquier comando (instalar, red, git commit, scripts…), lee cualquier web pública y cambia archivos dentro del proyecto. Siguen preguntando los comandos en rojo: borrar sin papelera (rm -rf), git push, publicar, sudo, descargar y ejecutar código, archivos protegidos (.env, claves, ~/.ssh, ~/.freevibe), comodines, texto pasado a una shell (echo … | bash) y argumentos calculados ($FLAGS, $(…)), salvo en herramientas que solo reciben archivos como cp o ls. Los archivos fuera del proyecto y los secretos siguen fuera de las herramientas de la IA, y los modelos de pago siguen preguntando",
} as const;

/**
 * Each mode's line in the /modo picker; the web's Modo menu gets the same words from `/meta` (P44, S6-R1-08).
 * The three basic modes say it in one plain line, with no shell names; Auto, Full and Accept all keep
 * their whole rule (the shell fine print), which `/ayuda modo` also prints.
 */
export const MODE_DETAILS = {
  ask: { en: "Asks before changing files or running commands", es: "Pregunta antes de cambiar archivos o ejecutar comandos" },
  "auto-edit": { en: "Changes files without asking; asks before running commands", es: "Cambia archivos sin preguntar; pregunta antes de ejecutar comandos" },
  auto: AUTO_MODE_DETAIL,
  plan: { en: "Reads and proposes a plan, without changing anything", es: "Lee y propone un plan, sin cambiar nada" },
  full: FULL_MODE_DETAIL,
  "accept-all": ACCEPT_ALL_MODE_DETAIL,
} as const satisfies Readonly<Record<PermissionMode, Localized>>;

function shortcutLines(ctx: ViewContext): SafeText[] {
  return [
    EMPTY_SAFE,
    ...indented(ctx.theme.style.bold(ui({ en: "Shortcuts", es: "Atajos" })), ctx),
    ...indented(ctx.theme.style.dim(ui({
      en: "Enter send · Alt+Enter newline · ⇧Tab mode · / commands · @ file · !cmd shell · Esc stop · Ctrl+C ×2 quit",
      es: "Enter enviar · Alt+Enter nueva línea · ⇧Tab modo · / comandos · @ archivo · !cmd shell · Esc parar · Ctrl+C ×2 salir",
    })), ctx),
  ];
}

/**
 * The short /ayuda's fine print, one labelled row each so a 100x30 terminal still shows «Empezar»: the keys the
 * status line does not already show (it has ⇧Tab and Ctrl+C), and the usage footnote (honesty rule 3) without
 * the ~/? legend, which /uso and /ayuda todo print next to the figures it explains.
 */
function shortFinePrintLines(ctx: ViewContext): SafeText[] {
  const labelled = (title: SafeText, text: SafeText): SafeText[] =>
    indented(joinSafe([ctx.theme.style.bold(title), ctx.theme.style.dim(text)], ui({ en: " ", es: " " })), ctx);
  return [
    ...labelled(ui({ en: "Shortcuts:", es: "Atajos:" }), ui({
      en: "Enter send · Alt+Enter newline · / commands · @ file · !cmd shell · Esc stop",
      es: "Enter enviar · Alt+Enter nueva línea · / comandos · @ archivo · !cmd shell · Esc parar",
    })),
    ...labelled(ui({ en: "Usage numbers:", es: "Cifras de uso:" }), ui(USAGE_FOOTNOTE)),
  ];
}

/** What Auto, Full and Accept all run without asking: the whole rule, word for word as the /modo picker and the cards say it. */
function modeRuleLines(ctx: ViewContext): SafeText[] {
  return [
    ...indented(ctx.theme.style.dim(uiFormat({ en: "Auto mode: {d}.", es: "Modo Auto: {d}." }, { d: ui(AUTO_MODE_DETAIL) })), ctx),
    ...indented(ctx.theme.style.dim(uiFormat({ en: "Full permissions: {d}.", es: "Permisos completos: {d}." }, { d: ui(FULL_MODE_DETAIL) })), ctx),
    ...indented(ctx.theme.style.dim(uiFormat({ en: "Accept all: {d}.", es: "Aceptar todo: {d}." }, { d: ui(ACCEPT_ALL_MODE_DETAIL) })), ctx),
  ];
}

/**
 * /ayuda: the key commands, then the shortcuts and the usage footnote on one labelled row each (see
 * shortFinePrintLines); "all" lists every command, the whole shortcuts block, what Auto, Full and Accept all
 * run unasked, and the usage legend. Both carry the usage footnote (honesty rule 3: it is always in /ayuda).
 * Only current-language names are shown.
 */
export function helpLines(ctx: ViewContext, scope: "key" | "all" = "key"): SafeText[] {
  const title = heading(ui({ en: "Commands", es: "Comandos" }), ctx);
  if (scope === "key") return [EMPTY_SAFE, ...title, ...keyGroupLines(ctx), EMPTY_SAFE, ...shortFinePrintLines(ctx), EMPTY_SAFE];
  const groups = HELP_GROUPS.flatMap((group) => [
    EMPTY_SAFE,
    ...indented(ctx.theme.style.bold(groupTitle(group)), ctx),
    ...HELP_COMMANDS.filter((entry) => entry.group === group).flatMap((entry) => entryLine(entry, ctx)),
  ]);
  return [EMPTY_SAFE, ...title, ...groups, ...shortcutLines(ctx), ...modeRuleLines(ctx), EMPTY_SAFE, ...usageLegend(ctx), EMPTY_SAFE];
}

/** What `/ayuda [arg]` shows: the key commands, every command ("todo" / "all"), or one command. */
export function helpFor(arg: string, ctx: ViewContext): SafeText[] {
  const word = arg.trim().toLowerCase();
  if (word === "") return helpLines(ctx);
  if (ALL_WORDS.includes(word)) return helpLines(ctx, "all");
  return helpDetailLines(word, ctx);
}

export function usageLegend(ctx: ViewContext): SafeText[] {
  const title = indented(ctx.theme.style.bold(ui({ en: "Usage numbers", es: "Cifras de uso" })), ctx);
  return [
    ...title,
    ...usageFootnote(ctx),
    ...indented(ctx.theme.style.dim(ui({ en: "X/Y only when live or official; “N left” only when reported by provider.", es: "X/Y solo cuando es en vivo u oficial; «quedan N» solo si lo dice el proveedor." })), ctx),
  ];
}

export function helpDetailLines(name: string, ctx: ViewContext): SafeText[] {
  const wanted = name.startsWith("/") ? name.toLowerCase() : `/${name.toLowerCase()}`;
  if (wanted === "/uso" || wanted === "/usage") {
    const entry = HELP_COMMANDS.find((item) => allNames(item).includes(wanted));
    return [...(entry ? entryLine(entry, ctx) : []), ...usageLegend(ctx)];
  }
  const entry = HELP_COMMANDS.find((item) => allNames(item).includes(wanted));
  if (!entry) return indented(uiFormat({ en: "Unknown command {c}. Type /help all to see every command.", es: "No existe el comando {c}. Escribe /ayuda todo para ver todos." }, { c: label(wanted, 40) }), ctx);
  const aliases = entry.names[getLang()].map((n) => label(n, 20));
  return [
    ...indented(dotted([groupTitle(entry.group), ctx.theme.style.dim(joinSafe(aliases, ui({ en: " · ", es: " · " })))]), ctx),
    ...entryLine(entry, ctx),
    // /ayuda modo: the fine print /modo's first page leaves out (what Auto, Full and Accept all run, and the shells).
    ...(entry.id === "/modo" ? modeRuleLines(ctx) : []),
  ];
}
