/**
 * A `!command` typed in the browser (web spec P03, P04, D22, SC-19): the TUI's shell rule (shell.ts
 * runUserShell: 120 s, redacted, sent to the model only when the command is plainly read-only) run as the
 * service's one `shell` activity. The input route already refused it in chat-only and with `app.webShell`
 * off; the switch is read again here, live, because a queued `!` runs later and the setting may have
 * changed meanwhile. The output card says whether the output reaches the model; a networked command on
 * the host warns once (host-notices.ts).
 */
import { classifierShellFor, resolveShell } from "../../agent/exec/shell.js";
import { runUserShell } from "../../agent/service/shell.js";
import { readAppState } from "../../app/app-state.js";
export const SHELL_COPY = {
    chatOnly: { es: "Solo chat en esta carpeta: los comandos con ! no se ejecutan.", en: "Chat only in this folder: ! commands do not run." },
    webShellOff: {
        es: "Los comandos con ! desde el navegador están desactivados en Ajustes › Agente.",
        en: "! commands from the browser are turned off in Settings › Agent.",
    },
    notRun: { es: "El comando no se ejecutó.", en: "The command did not run." },
    empty: { es: "Escribe un comando después de !.", en: "Type a command after !." },
};
/** app.json `webShell` (D22), read now: unset means on. */
export async function webShellSetting() {
    return (await readAppState()).webShell !== false;
}
/** Why a `!` may not run from the browser now, or undefined when it may. */
export async function shellRefusal(chatOnly, webShell) {
    if (chatOnly)
        return SHELL_COPY.chatOnly;
    return (await webShell()) ? undefined : SHELL_COPY.webShellOff;
}
export async function runWebShell(command, deps) {
    const { service } = deps;
    const warn = (text) => service.publish({ type: "info", tone: "warn", text });
    const refusal = await shellRefusal(deps.chatOnly, deps.webShell);
    if (refusal !== undefined)
        return warn(refusal);
    if (command === "")
        return warn(SHELL_COPY.empty);
    const session = deps.session();
    if (session === undefined)
        return warn(SHELL_COPY.notRun);
    const outcome = await runUserShell({
        command, executor: session.executor, redactor: session.redactor, chatOnly: deps.chatOnly,
        classifierShell: classifierShellFor(resolveShell({ override: deps.shellOverride() }).kind),
        activity: (work) => service.runActivity("shell", work),
    });
    if (outcome.kind === "chat-only")
        return warn(SHELL_COPY.chatOnly);
    if (outcome.kind === "not-run")
        return warn(SHELL_COPY.notRun);
    service.noteOutput(outcome.output);
    service.publish({ type: "shell-output", command: session.redactor.redact(command), output: outcome.output, sentToModel: outcome.note !== undefined, where: service.sandbox.current() !== undefined ? "sandbox" : "host" });
    deps.notices.shellRan(outcome.network);
    if (outcome.note !== undefined)
        deps.noteForModel(outcome.note);
}
