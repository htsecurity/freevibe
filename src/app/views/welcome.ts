import type { PermissionMode } from "../../agent/types.js";
import { joinSafe, safeNumber, ui, uiFormat, type SafeText } from "../../lib/safe-text.js";
import { textWidth } from "../../tui/width.js";
import { compact, dotted, heading, indented, label, labelled, MAX_PATH, SPACE, type ViewContext } from "./format.js";
import { modeLabel } from "./footer.js";
import { modelName } from "./model-picker.js";

/**
 * The welcome header (spec §7.2, A1, A12): version and tagline, folder, mode, who answers,
 * loaded instructions and the key hints. Printed once into the scrollback.
 */

export interface WelcomeModel {
  readonly version: string;
  /** Display path (`~/proyectos/panaderia`). */
  readonly folder: string;
  readonly git: boolean;
  readonly mode: PermissionMode;
  /** Route alias or provider/model. */
  readonly model: string;
  /** Ready cloud providers, in route order. */
  readonly ready: readonly { readonly name: string; readonly keyless: boolean }[];
  readonly local?: { readonly model: string; readonly contextTokens?: number };
  readonly instructions: readonly { readonly name: string; readonly bytes: number }[];
  /** §10: the folder is inside a git repo but not at its root. */
  readonly subfolder?: boolean;
}

const LABEL_WIDTH = 8;

function versionLine(version: string): SafeText {
  return uiFormat({ en: "freevibe {v} — every free AI, one program", es: "freevibe {v} — todas las IA gratis, un programa" }, { v: label(version, 20) });
}

function folderValue(model: WelcomeModel): SafeText {
  const git = model.git ? ui({ en: " (git)", es: " (git)" }) : ui({ en: "", es: "" });
  return joinSafe([label(model.folder, MAX_PATH), git]);
}

function modeValue(mode: PermissionMode): SafeText {
  return uiFormat({ en: "{m} (⇧Tab changes)", es: "{m} (⇧Tab cambia)" }, { m: modeLabel(mode) });
}

function readyValue(model: WelcomeModel): SafeText {
  const cloud = model.ready.map((item) => (item.keyless ? joinSafe([label(item.name), ui({ en: " (no key)", es: " (sin clave)" })]) : label(item.name)));
  const local = model.local
    ? uiFormat({ en: "local: {m}", es: "local: {m}" }, { m: model.local.contextTokens !== undefined ? joinSafe([label(model.local.model), ui({ en: " (", es: " (" }), compact(model.local.contextTokens), ui({ en: ")", es: ")" })]) : label(model.local.model) })
    : undefined;
  const readyList = cloud.length > 0
    ? uiFormat({ en: "ready: {l}", es: "listos: {l}" }, { l: joinSafe(cloud, ui({ en: ", ", es: ", " })) })
    : ui({ en: "nothing ready in the cloud (/keys or /local)", es: "nada listo en la nube (/claves o /local)" });
  return joinSafe([modelName(model.model), ui({ en: " → ", es: " → " }), dotted([readyList, local])]);
}

function instructionsLine(model: WelcomeModel, ctx: ViewContext): SafeText[] {
  if (model.instructions.length === 0) return indented(ctx.theme.style.dim(ui({ en: "Instructions: none (/init writes AGENTS.md)", es: "Instrucciones: ninguna (/init escribe AGENTS.md)" })), ctx);
  const files = model.instructions.map((file) => uiFormat({ en: "{n} ({s} KB)", es: "{n} ({s} KB)" }, { n: label(file.name, 80), s: safeNumber(file.bytes / 1024, { maximumFractionDigits: 1 }) }));
  return indented(uiFormat({ en: "Instructions: {f}", es: "Instrucciones: {f}" }, { f: joinSafe(files, ui({ en: ", ", es: ", " })) }), ctx);
}

/** Folder and mode share a row when the width allows (§7.2), otherwise one row each. */
function folderAndMode(model: WelcomeModel, ctx: ViewContext): SafeText[] {
  const folderName = ui({ en: "Folder", es: "Carpeta" });
  const modeName = ui({ en: "Mode", es: "Modo" });
  const folder = labelled(folderName, folderValue(model), LABEL_WIDTH, ctx);
  const mode = joinSafe([modeName, SPACE(), SPACE(), modeValue(model.mode)]);
  const first = folder[0];
  if (folder.length === 1 && first !== undefined && textWidth(first) + 4 + textWidth(mode) <= ctx.width) {
    return [joinSafe([first, SPACE(), SPACE(), SPACE(), SPACE(), mode])];
  }
  return [...folder, ...labelled(modeName, modeValue(model.mode), LABEL_WIDTH, ctx)];
}

export function welcomeLines(model: WelcomeModel, ctx: ViewContext): SafeText[] {
  const { theme } = ctx;
  const hints = ui({ en: "/help commands · /keys more free AI · /usage usage · Esc stops · Ctrl+C ×2 quits", es: "/ayuda comandos · /claves más IA gratis · /uso consumo · Esc para · Ctrl+C ×2 sale" });
  const subfolder = model.subfolder ? indented(theme.style.yellow(ui({ en: "The agent will only see this subfolder.", es: "El agente solo verá esta subcarpeta." })), ctx) : [];
  return [
    ...heading(versionLine(model.version), ctx),
    ...folderAndMode(model, ctx),
    ...labelled(ui({ en: "Model", es: "Modelo" }), readyValue(model), LABEL_WIDTH, ctx),
    ...instructionsLine(model, ctx),
    ...subfolder,
    ...indented(theme.style.dim(hints), ctx),
  ];
}
