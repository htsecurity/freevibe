import type { GrantStore } from "../../agent/permissions/grants.js";
import type { PermissionMode } from "../../agent/types.js";
import { ui, uiFormat, type SafeText } from "../../lib/safe-text.js";
import type { ChoiceOption } from "../../tui/screen.js";
import { modeFor } from "../app-state.js";
import type { AppController } from "../controller.js";
import { modeLabel } from "../views/footer.js";
import { AUTO_MODE_DETAIL, FULL_MODE_DETAIL } from "../views/help.js";
import { confirm, select, type DialogApp } from "./dialogs.js";

/**
 * /modo: the session's permission mode. Manual (ask), Auto-edit, Auto and Plan can also be saved as the
 * default; Full is for this session only and, on the host, needs a confirmation with Cancel preselected.
 * Turning Auto on outside the sandbox prints autoHostNotice (controller.ts setSessionMode, also on
 * Shift+Tab, /ajustes and a saved default at startup).
 */

/** The part of the app /modo uses, so tests can drive it with fakes. */
export type ModeApp = DialogApp & Pick<AppController, "commit" | "view" | "setSessionMode" | "chatOnly"> & {
  readonly sandboxSession: object | undefined;
  readonly session: { readonly grants: Pick<GrantStore, "list" | "clear"> };
};

const FULL_NAMES = new Set(["full", "completo", "completos", "total"]);

export function sessionModeFor(value: string): PermissionMode | undefined {
  return FULL_NAMES.has(value.toLowerCase()) ? "full" : modeFor(value);
}

export function modeUsage(): SafeText {
  return ui({ en: "Use manual, edit, auto, plan or full.", es: "Usa manual, editar, auto, plan o completo." });
}

function modeChoices(app: ModeApp): readonly ChoiceOption<PermissionMode>[] {
  const { style } = app.view().theme;
  return [
    { value: "ask", label: modeLabel("ask"), detail: ui({ en: "Approve each edit and each command that needs it", es: "Apruebas cada edición y cada comando que lo necesite" }) },
    { value: "auto-edit", label: modeLabel("auto-edit"), detail: ui({ en: "Edit files without asking; commands still ask", es: "Edita archivos sin preguntar; los comandos siguen preguntando" }) },
    { value: "auto", label: modeLabel("auto"), detail: ui(AUTO_MODE_DETAIL) },
    { value: "plan", label: modeLabel("plan"), detail: ui({ en: "Describe changes only; nothing is edited or run", es: "Solo describe cambios; no edita ni ejecuta nada" }) },
    { value: "full", label: style.yellow(modeLabel("full")), detail: ui(FULL_MODE_DETAIL) },
  ];
}

/**
 * Full on the host runs commands with the user's own access, so it is confirmed first. It says exactly
 * what runs unasked (policy.ts fullRuns, the closed grammar: any existing script or Make target, deploy
 * too; review R2-1), that git and everything else still ask (polish review F1-F3), that PowerShell
 * asks for everything and other shells than bash or /bin/sh for all but the look-ups every mode runs
 * (R2-2, R3 F5), and that the AI can still write code and run it through a project script: only the sandbox isolates it. The body is
 * prose, so it wraps at spaces (R2-5).
 */
async function confirmFull(app: ModeApp): Promise<boolean> {
  if (app.chatOnly || app.sandboxSession) return true;
  return confirm(app, ui({ en: "Enable full permissions for this session?", es: "¿Activar permisos completos durante esta sesión?" }), [
    ui({
      en: "Without asking, the agent reads files, runs any project script (npm run …, make …), deploy or publish too if they exist, and changes files inside the project. git and everything else still ask. In PowerShell, every command asks; with a shell other than bash or /bin/sh in /settings (zsh, fish…), everything asks except look-ups such as ls or pwd, which no mode asks about.",
      es: "Sin preguntar, el agente lee archivos, ejecuta cualquier script del proyecto (npm run …, make …), también deploy o publish si existen, y cambia archivos dentro del proyecto. git y todo lo demás siguen preguntando. En PowerShell, pregunta cualquier comando; con un shell que no sea bash ni /bin/sh en /ajustes (zsh, fish…), pregunta todo salvo consultas como ls o pwd, que no preguntan en ningún modo.",
    }),
    ui({
      en: "On your computer, Full permissions mode lets the AI write code and run it through the project's scripts, with your account's access. To really isolate it, use the sandbox (/sandbox).",
      es: "En tu ordenador, el modo Permisos completos deja que la IA escriba código y lo ejecute con los scripts del proyecto, con el acceso de tu cuenta. Para aislarlo de verdad, usa el sandbox (/sandbox).",
    }),
    ui({ en: "Switch back at any time with /mode manual or Shift+Tab.", es: "Vuelve al modo manual cuando quieras con /modo manual o Shift+Tab." }),
  ], { prose: true });
}

/** The one line shown when Auto is turned on outside the sandbox (policy.ts autoTask, changes.ts). */
export function autoHostNotice(): SafeText {
  return ui({
    en: "Auto outside the sandbox: tests and builds run unasked only while the AI has written nothing since you last let them run; otherwise they ask, because they would run its code on this computer with your account. To run them isolated: /sandbox.",
    es: "Auto fuera del sandbox: los tests y builds se ejecutan sin preguntar solo si la IA no ha escrito nada desde la última vez que los dejaste ejecutar; si no, preguntan, porque ejecutarían su código en este ordenador con tu cuenta. Para ejecutarlos aislados: /sandbox.",
  });
}

export async function sessionModeCommand(app: ModeApp, arg: string): Promise<void> {
  const typed = arg.trim();
  const mode = typed ? sessionModeFor(typed) : await select(app, ui({ en: "Permission mode", es: "Modo de permisos" }), modeChoices(app));
  if (!mode) {
    if (typed) app.commit(modeUsage());
    return;
  }
  if (mode === "full" && !await confirmFull(app)) return;
  const hadGrants = app.session.grants.list().length > 0;
  if (mode === "ask") app.session.grants.clear();
  app.setSessionMode(mode);
  app.commit(uiFormat({ en: "Mode: {m}", es: "Modo: {m}" }, { m: modeLabel(mode) }));
  if (mode === "ask" && hadGrants) app.commit(ui({ en: "Session command grants cleared: every command asks again.", es: "Permisos de comandos de la sesión borrados: cada comando vuelve a preguntar." }));
}
