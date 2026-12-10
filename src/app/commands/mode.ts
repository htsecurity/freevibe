import { fullConsentNeeded } from "../../agent/service/consent.js";
import type { PermissionMode } from "../../agent/types.js";
import { ui, uiFormat, type SafeText } from "../../lib/safe-text.js";
import { cardText } from "../views/format.js";
import type { ChoiceOption } from "../../tui/screen.js";
import type { AppController } from "../controller.js";
import { modeLabel } from "../views/footer.js";
import { AUTO_HOST_NOTICE, FULL_MODE_COPY } from "../../agent/service/copy.js";
import { MODE_DETAILS } from "../views/help.js";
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
};

/** Moved to the shared service (slash-dispatch.ts); re-exported for one release. */
export { sessionModeFor } from "../../agent/service/slash-dispatch.js";
import { sessionModeFor } from "../../agent/service/slash-dispatch.js";

export function modeUsage(): SafeText {
  return ui({ en: "Use ask, auto-edit, auto, plan or full.", es: "Usa preguntar, auto-editar, auto, plan o completo." });
}

function modeChoices(app: ModeApp): readonly ChoiceOption<PermissionMode>[] {
  const { style } = app.view().theme;
  return [
    { value: "ask", label: modeLabel("ask"), detail: ui(MODE_DETAILS.ask) },
    { value: "auto-edit", label: modeLabel("auto-edit"), detail: ui(MODE_DETAILS["auto-edit"]) },
    { value: "auto", label: modeLabel("auto"), detail: ui(MODE_DETAILS.auto) },
    { value: "plan", label: modeLabel("plan"), detail: ui(MODE_DETAILS.plan) },
    { value: "full", label: style.yellow(modeLabel("full")), detail: ui(MODE_DETAILS.full) },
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
  if (!fullConsentNeeded(app.sandboxSession ? "sandbox" : "host", app.chatOnly)) return true;
  // consent/full-mode (cards.ts fullModeCard): the same words and the same Cancel default; prose wraps at spaces.
  return confirm(app, ui(FULL_MODE_COPY.title), FULL_MODE_COPY.body.map(cardText), { prose: true });
}

/** The one line shown when Auto is turned on outside the sandbox (policy.ts autoTask, changes.ts). */
export function autoHostNotice(): SafeText {
  return ui(AUTO_HOST_NOTICE);
}

export async function sessionModeCommand(app: ModeApp, arg: string): Promise<void> {
  const typed = arg.trim();
  const mode = typed ? sessionModeFor(typed) : await select(app, ui({ en: "Permission mode", es: "Modo de permisos" }), modeChoices(app));
  if (!mode) {
    if (typed) app.commit(modeUsage());
    return;
  }
  if (mode === "full" && !await confirmFull(app)) return;
  const modeLine = uiFormat({ en: "Mode: {m}", es: "Modo: {m}" }, { m: modeLabel(mode) });
  // The service clears the grants on Manual and its `grants-cleared` notice prints the line (S3-R2-03);
  // the Mode line goes first for Manual, after the Auto notice otherwise, as /modo always printed them.
  if (mode === "ask") app.commit(modeLine);
  app.setSessionMode(mode);
  if (mode !== "ask") app.commit(modeLine);
}
