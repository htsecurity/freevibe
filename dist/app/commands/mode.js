import { acceptAllConsent, fullConsentNeeded } from "../../agent/service/consent.js";
import { ui, uiFormat } from "../../lib/safe-text.js";
import { cardText, unreachable } from "../views/format.js";
import { modeLabel } from "../views/footer.js";
import { ACCEPT_ALL_COPY, ACCEPT_ALL_SANDBOX_REFUSAL, AUTO_HOST_NOTICE, CONFIRM_COPY, FULL_MODE_COPY } from "../../agent/service/copy.js";
import { CYCLE_MODES } from "../modes.js";
import { MODE_DETAILS } from "../views/help.js";
import { confirm } from "./dialogs.js";
/** Moved to the shared service (slash-dispatch.ts); re-exported for one release. */
export { sessionModeFor } from "../../agent/service/slash-dispatch.js";
import { sessionModeFor } from "../../agent/service/slash-dispatch.js";
export function modeUsage() {
    return ui({ en: "Use ask, auto-edit, auto, plan, full or accept-all.", es: "Usa preguntar, auto-editar, auto, plan, completo o aceptar-todo." });
}
/** Page 1's row that opens the other modes. */
const MORE_MODES = "more";
const MODE_COPY = {
    title: { en: "Permission mode", es: "Modo de permisos" },
    more: { en: "More modes…", es: "Más modos…" },
    moreTitle: { en: "More modes", es: "Más modos" },
};
/** What each basic mode does, as it reads after its name and a dash (MODE_DETAILS says the same as a sentence for the web). */
const BASIC_MODE_LINES = {
    ask: { en: "asks before changing files or running commands", es: "pregunta antes de cambiar archivos o ejecutar comandos" },
    "auto-edit": { en: "changes files without asking; asks before running commands", es: "cambia archivos sin preguntar; pregunta antes de ejecutar comandos" },
    plan: { en: "reads and proposes a plan, without changing anything", es: "lee y propone un plan, sin cambiar nada" },
};
/** A cycled mode's line after the dash; Auto is never in CYCLE_MODES, but if it were it would show its whole rule. */
function basicLine(mode) {
    switch (mode) {
        case "ask": return ui(BASIC_MODE_LINES.ask);
        case "auto-edit": return ui(BASIC_MODE_LINES["auto-edit"]);
        case "plan": return ui(BASIC_MODE_LINES.plan);
        case "auto": return ui(MODE_DETAILS.auto);
        default: return unreachable(mode);
    }
}
/** Page 1: the three basic modes, one line each (name — what it does), then «Más modos…». No Cancel row: Esc closes it. */
function basicChoices() {
    return [
        ...CYCLE_MODES.map((mode) => ({ value: mode, label: uiFormat({ en: "{m} — {d}", es: "{m} — {d}" }, { m: modeLabel(mode), d: basicLine(mode) }) })),
        { value: MORE_MODES, label: ui(MODE_COPY.more) },
    ];
}
/** «Más modos…»: Auto, Full and Accept all with today's labels and whole rules; each keeps its own confirmation. */
function moreChoices(app) {
    const { style } = app.view().theme;
    return [
        { value: "auto", label: modeLabel("auto"), detail: ui(MODE_DETAILS.auto) },
        { value: "full", label: style.yellow(modeLabel("full")), detail: ui(MODE_DETAILS.full) },
        { value: "accept-all", label: style.danger(modeLabel("accept-all")), detail: ui(MODE_DETAILS["accept-all"]) },
    ];
}
function modePage(app, title, options) {
    const prompt = { title, body: [], bodyWrap: "words", options, initialIndex: 0, cancelValue: undefined, tone: "normal", hint: ui(CONFIRM_COPY.pickerHint) };
    return app.screen.choose(prompt);
}
/** The picker: page 1, and «Más modos…» when picked. Esc on either page leaves the mode as it is. */
async function pickSessionMode(app) {
    const first = await modePage(app, ui(MODE_COPY.title), basicChoices());
    return first === MORE_MODES ? modePage(app, ui(MODE_COPY.moreTitle), moreChoices(app)) : first;
}
/**
 * /ajustes → Modo, the mode saved as the default: /modo's page 1, and «Más modos…» with Auto alone, the one
 * other mode that can be saved. Full and Accept all are never offered: they are per session and confirmed on /modo.
 */
export async function pickSavedMode(app) {
    const first = await modePage(app, ui(MODE_COPY.title), basicChoices());
    if (first !== MORE_MODES)
        return first;
    return modePage(app, ui(MODE_COPY.moreTitle), [{ value: "auto", label: modeLabel("auto"), detail: ui(MODE_DETAILS.auto) }]);
}
/**
 * Full on the host runs commands with the user's own access, so it is confirmed first. It says exactly
 * what runs unasked (policy.ts fullRuns, the closed grammar: any existing script or Make target, deploy
 * too; review R2-1), that git and everything else still ask (polish review F1-F3), that PowerShell
 * asks for everything and other shells than bash or /bin/sh for all but the look-ups every mode runs
 * (R2-2, R3 F5), and that the AI can still write code and run it through a project script: only the sandbox isolates it. The body is
 * prose, so it wraps at spaces (R2-5).
 */
async function confirmFull(app) {
    if (!fullConsentNeeded(app.sandboxSession ? "sandbox" : "host", app.chatOnly))
        return true;
    // consent/full-mode (cards.ts fullModeCard): the same words and the same Cancel default; prose wraps at spaces.
    return confirm(app, ui(FULL_MODE_COPY.title), FULL_MODE_COPY.body.map(cardText), { prose: true });
}
/**
 * Accept all: refused in a sandbox session (one line, no card); on the host its own danger card, the same
 * words and Cancel default as the web's `consent/accept-all` (cards.ts acceptAllCard); none in chat-only.
 */
async function confirmAcceptAll(app) {
    const need = acceptAllConsent(app.sandboxSession ? "sandbox" : "host", app.chatOnly);
    if (need === "refused") {
        app.commit(ui(ACCEPT_ALL_SANDBOX_REFUSAL));
        return false;
    }
    if (need === "none")
        return true;
    return confirm(app, ui(ACCEPT_ALL_COPY.title), ACCEPT_ALL_COPY.body.map(cardText), { prose: true, tone: "danger" });
}
/** The one line shown when Auto is turned on outside the sandbox (policy.ts autoTask, changes.ts). */
export function autoHostNotice() {
    return ui(AUTO_HOST_NOTICE);
}
export async function sessionModeCommand(app, arg) {
    const typed = arg.trim();
    const mode = typed ? sessionModeFor(typed) : await pickSessionMode(app);
    if (!mode) {
        if (typed)
            app.commit(modeUsage());
        return;
    }
    if (mode === "full" && !await confirmFull(app))
        return;
    if (mode === "accept-all" && !await confirmAcceptAll(app))
        return;
    const modeLine = uiFormat({ en: "Mode: {m}", es: "Modo: {m}" }, { m: modeLabel(mode) });
    // The service clears the grants on Manual and its `grants-cleared` notice prints the line (S3-R2-03);
    // the Mode line goes first for Manual, after the Auto notice otherwise, as /modo always printed them.
    if (mode === "ask")
        app.commit(modeLine);
    const result = await app.setSessionMode(mode);
    if (result.status === "refused") {
        app.commit(result.code === "host-only" ? ui(ACCEPT_ALL_SANDBOX_REFUSAL) : ui(MODE_NOT_CHANGED));
        return;
    }
    if (mode !== "ask")
        app.commit(modeLine);
}
/** The service had no open session for /modo (a closed or missing one). */
const MODE_NOT_CHANGED = { en: "The mode did not change: no session is open.", es: "El modo no ha cambiado: no hay ninguna sesión abierta." };
