import type { Lang } from "../../lib/lang.js";
import { joinSafe, ui, uiFormat, type SafeText } from "../../lib/safe-text.js";
import type { ChoicePrompt } from "../../tui/screen.js";
import { count, indented, label, MAX_PATH, prose, proseLabel, shortFolder, SPACE, unreachable, type ViewContext } from "./format.js";

export interface FirstRunModel {
  readonly folder: string;
  readonly keyless?: {
    readonly name: string;
    readonly hourlyLimit?: number;
    readonly sharedNetwork: boolean;
    readonly mayTrain: boolean;
  };
  readonly localSuggestion?: string;
}

export type FirstRunChoice = "trust" | "exit";

function keylessSummary(keyless: NonNullable<FirstRunModel["keyless"]>, ctx: ViewContext): SafeText[] {
  const name = label(keyless.name);
  const limit = keyless.hourlyLimit !== undefined
    ? keyless.sharedNetwork
      ? uiFormat({ en: "{n} req/h shared", es: "{n} pet./h compartidas" }, { n: count(keyless.hourlyLimit) })
      : uiFormat({ en: "{n} req/h", es: "{n} pet./h" }, { n: count(keyless.hourlyLimit) })
    : ui({ en: "free tier", es: "plan gratis" });
  const ready = uiFormat(
    { en: "Ready out of the box with {p} ({l}). Add any API anytime with /apis.", es: "Listo para empezar gratis con {p} ({l}). Conecta cualquier API en /apis." },
    { p: name, l: limit },
  );
  const note = keyless.mayTrain
    ? [ctx.theme.style.yellow(joinSafe([ctx.theme.glyph.warn, SPACE(), uiFormat({ en: "Free {p} may log prompts. Use /local or your own API key for private code.", es: "{p} gratis puede guardar prompts. Usa /local o tu propia API para código privado." }, { p: name })]))]
    : [];
  return [ready, ...note];
}

export function firstRunPrompt(model: FirstRunModel, ctx: ViewContext): ChoicePrompt<FirstRunChoice> {
  const folder = ctx.theme.style.bold(shortFolder(model.folder, MAX_PATH));
  const intro = ui({
    en: "freevibe will read files here and ask before editing or running commands.",
    es: "freevibe leerá archivos aquí y te pedirá permiso antes de editar o ejecutar comandos.",
  });
  const providerInfo = model.keyless
    ? keylessSummary(model.keyless, ctx)
    : [ui({ en: "Connect a free or paid API with /apis, or use Ollama with /local.", es: "Conecta cualquier API gratis o de pago con /apis, o usa Ollama con /local." })];
  const local = model.localSuggestion !== undefined
    ? [uiFormat({ en: "Local model detected: {m} (type /local for 100% offline).", es: "Modelo local detectado: {m} (usa /local para trabajar 100% offline)." }, { m: label(model.localSuggestion) })]
    : [];
  return {
    title: ui({ en: "Open project workspace", es: "Abrir proyecto" }),
    body: [folder, ...[intro, ...providerInfo, ...local].flatMap((text) => prose(text, ctx))],
    options: [
      { label: ui({ en: "Yes, trust this folder and start", es: "Sí, confiar en esta carpeta y empezar" }), value: "trust" },
      { label: ui({ en: "Quit", es: "Salir" }), value: "exit" },
    ],
    initialIndex: 0,
    cancelValue: "exit",
    tone: "normal",
    hint: ui({ en: "Enter to confirm · Esc to quit", es: "Enter para confirmar · Esc para salir" }),
  };
}

export type LanguageChoice = Lang | "skip";

/** First run with no saved language: Español / English, preselected with the detected one. Esc keeps it unsaved. */
export function languagePrompt(detected: Lang): ChoicePrompt<LanguageChoice> {
  return {
    title: ui({ en: "Language · Idioma", es: "Idioma · Language" }),
    body: [],
    options: [
      { label: ui({ en: "Español", es: "Español" }), value: "es" },
      { label: ui({ en: "English", es: "English" }), value: "en" },
    ],
    initialIndex: detected === "es" ? 0 : 1,
    cancelValue: "skip",
    tone: "normal",
    hint: ui({ en: "Enter to choose · change it later with /lang", es: "Enter para elegir · cámbialo luego con /idioma" }),
  };
}

export type HomeFolderChoice = "create" | "stay" | "exit";

export function homeFolderPrompt(ctx: ViewContext): ChoicePrompt<HomeFolderChoice> {
  return {
    title: ui({ en: "You are in your home folder", es: "Estás en tu carpeta personal" }),
    body: prose(ui({ en: "The agent could read and change anything here.", es: "El agente podría leer y cambiar cualquier cosa de aquí." }), ctx),
    options: [
      { label: proseLabel(ui({ en: "Create a project folder and work there", es: "Crear una carpeta de proyecto y trabajar allí" }), ctx), value: "create", detail: ui({ en: "asks for a name and creates ~/proyectos/<name>", es: "pide un nombre y crea ~/proyectos/<nombre>" }) },
      { label: ui({ en: "Stay here anyway", es: "Seguir aquí de todos modos" }), value: "stay" },
      { label: ui({ en: "Quit", es: "Salir" }), value: "exit" },
    ],
    initialIndex: 0,
    cancelValue: "exit",
    tone: "normal",
  };
}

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

export function nextTimeLine(folder: string): SafeText {
  return uiFormat({ en: "Next time: cd {f} && freevibe", es: "La próxima vez: cd {f} && freevibe" }, { f: label(folder, MAX_PATH) });
}
