import { joinSafe, ui, uiFormat, type SafeText } from "../../lib/safe-text.js";
import type { ChoicePrompt } from "../../tui/screen.js";
import { count, indented, label, MAX_PATH, prose, proseLabel, SPACE, unreachable, type ViewContext } from "./format.js";

/**
 * First run and the folder guard (spec §7.3, §10, A13.8): the trust card with Kilo's shared limit
 * and its privacy warning, the `$HOME` warning, and the refusal for folders the agent never works in.
 */

export interface FirstRunModel {
  /** Display path of the folder. */
  readonly folder: string;
  /** The keyless provider that answers with zero keys (Kilo), when it is ready. */
  readonly keyless?: {
    readonly name: string;
    /** The catalog's published hourly limit for keyless use; absent ⇒ "no published number". */
    readonly hourlyLimit?: number;
    /** Shared with everyone on the same network (scope "ip"). */
    readonly sharedNetwork: boolean;
    /** Its catalog privacy says it may keep and use what is sent. */
    readonly mayTrain: boolean;
  };
  /** A tools-capable Ollama model is installed and `localModel` is unset. */
  readonly localSuggestion?: string;
}

export type FirstRunChoice = "trust" | "exit";

function keylessLines(keyless: NonNullable<FirstRunModel["keyless"]>, ctx: ViewContext): SafeText[] {
  const name = label(keyless.name);
  const limit = keyless.hourlyLimit !== undefined
    ? keyless.sharedNetwork
      ? uiFormat({ en: "{n} requests per hour, shared with everyone on your network", es: "{n} peticiones por hora, compartidas con todos los de tu red" }, { n: count(keyless.hourlyLimit) })
      : uiFormat({ en: "{n} requests per hour", es: "{n} peticiones por hora" }, { n: count(keyless.hourlyLimit) })
    : ui({ en: "its limit is not published", es: "su límite no está publicado" });
  const start = uiFormat(
    { en: "You can start for free now: with no keys {p} answers ({l}; each agent step is 1 request).", es: "Ya puedes empezar gratis: sin claves responde {p} ({l}; cada paso del agente es 1 petición)." },
    { p: name, l: limit },
  );
  const warning = keyless.mayTrain
    ? [
        ctx.theme.style.yellow(joinSafe([ctx.theme.glyph.warn, SPACE(), uiFormat({ en: "Free {p} may keep and use what you send, including the code it reads.", es: "{p} gratis puede guardar y usar lo que envías, incluido el código que lea." }, { p: name })])),
        ui({ en: "  Don't use it with client data. Private: /local (on your computer).", es: "  No lo uses con datos de clientes. Privado: /local (en tu ordenador)." }),
      ]
    : [];
  return [start, ...warning];
}

export function firstRunPrompt(model: FirstRunModel, ctx: ViewContext): ChoicePrompt<FirstRunChoice> {
  const intro = [
    ctx.theme.style.bold(label(model.folder, MAX_PATH)),
    ui({ en: "freevibe will read files here and ask before changing anything or running commands.", es: "freevibe leerá archivos de aquí y te pedirá permiso antes de cambiar nada o ejecutar comandos." }),
  ];
  const keyless = model.keyless ? keylessLines(model.keyless, ctx) : [ui({ en: "No free AI is ready yet: /keys adds one (about 2 min), /local uses your computer.", es: "Todavía no hay IA gratis lista: /claves añade una (unos 2 min), /local usa tu ordenador." })];
  const more = ui({ en: "More free AI and more quota: /keys (Gemini, Groq… about 2 min) · Your usage: /usage", es: "Más IA gratis y más cupo: /claves (Gemini, Groq… unos 2 min) · Tu consumo: /uso" });
  const local = model.localSuggestion !== undefined
    ? [uiFormat({ en: "You have {m} on your computer: type /local to work without sending anything out.", es: "Tienes {m} en tu ordenador: escribe /local para trabajar sin enviar nada fuera." }, { m: label(model.localSuggestion) })]
    : [];
  const [folder, ...rest] = [...intro, ...keyless, more, ...local];
  return {
    title: ui({ en: "Shall we work in this folder?", es: "¿Trabajamos en esta carpeta?" }),
    body: [...(folder ? [folder] : []), ...rest.flatMap((text) => prose(text, ctx))],
    options: [
      { label: ui({ en: "Yes, work here", es: "Sí, trabajar aquí" }), value: "trust" },
      { label: ui({ en: "No, quit", es: "No, salir" }), value: "exit" },
    ],
    initialIndex: 0,
    cancelValue: "exit",
    tone: "normal",
  };
}

export type HomeFolderChoice = "create" | "stay" | "exit";

/** §10.4: `$HOME` is a warning, not a refusal (normal mode). */
export function homeFolderPrompt(ctx: ViewContext): ChoicePrompt<HomeFolderChoice> {
  return {
    title: ui({ en: "You are in your home folder", es: "Estás en tu carpeta personal" }),
    body: prose(ui({ en: "The agent could read and change anything here.", es: "El agente podría leer y cambiar cualquier cosa de aquí." }), ctx),
    options: [
      { label: proseLabel(ui({ en: "Create a folder for the project and work there", es: "Crear una carpeta para el proyecto y trabajar allí" }), ctx), value: "create", detail: ui({ en: "asks for a name and creates ~/proyectos/<name>", es: "pide un nombre y crea ~/proyectos/<nombre>" }) },
      { label: ui({ en: "Stay here anyway", es: "Seguir aquí de todos modos" }), value: "stay" },
      { label: ui({ en: "Quit", es: "Salir" }), value: "exit" },
    ],
    initialIndex: 0,
    cancelValue: "exit",
    tone: "normal",
  };
}

/** Why a folder is refused for agent work (chat only), §10.4 and A13.8. */
export type RefusedFolder = "filesystem-root" | "system-folder" | "inside-freevibe-home" | "inside-work-root" | "protected-root";

export function refusedFolderLines(reason: RefusedFolder, ctx: ViewContext): SafeText[] {
  const why = refusedText(reason);
  return [
    ...indented(joinSafe([ctx.theme.style.red(ctx.theme.glyph.fail), SPACE(), why]), ctx, ui({ en: " ", es: " " })),
    ...indented(ui({ en: "The agent won't work here (chat only). Create a project folder and open freevibe there.", es: "El agente no trabaja aquí (solo chat). Crea una carpeta de proyecto y abre freevibe allí." }), ctx),
  ];
}

function refusedText(reason: RefusedFolder): SafeText {
  switch (reason) {
    case "filesystem-root":
      return ui({ en: "This is the root of the disk.", es: "Esta es la raíz del disco." });
    case "system-folder":
      return ui({ en: "This is a system folder.", es: "Esta es una carpeta del sistema." });
    case "inside-freevibe-home":
      return ui({ en: "This is inside freevibe's own folder (~/.freevibe).", es: "Esto está dentro de la carpeta de freevibe (~/.freevibe)." });
    case "inside-work-root":
      return ui({ en: "This is inside freevibe's sandbox copies (~/.freevibe-work).", es: "Esto está dentro de las copias aisladas de freevibe (~/.freevibe-work)." });
    case "protected-root":
      return ui({ en: "This folder holds secrets (.git, .ssh, .aws…) and is always denied.", es: "Esta carpeta guarda secretos (.git, .ssh, .aws…) y siempre está denegada." });
    default:
      return unreachable(reason);
  }
}

/** The hint printed after "create": `La próxima vez: cd ~/proyectos/<nombre> && freevibe`. */
export function nextTimeLine(folder: string): SafeText {
  return uiFormat({ en: "Next time: cd {f} && freevibe", es: "La próxima vez: cd {f} && freevibe" }, { f: label(folder, MAX_PATH) });
}
