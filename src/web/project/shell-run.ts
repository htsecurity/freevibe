/**
 * A `!command` typed in the browser (web spec P03, P04, D22, SC-19): the TUI's shell rule (shell.ts
 * runUserShell: 120 s, redacted, sent to the model only when the command is plainly read-only) run as the
 * service's one `shell` activity. The input route already refused it in chat-only and with `app.webShell`
 * off; the switch is read again here, live, because a queued `!` runs later and the setting may have
 * changed meanwhile. The output card says whether the output reaches the model; a networked command on
 * the host warns once (host-notices.ts).
 */
import { classifierShellFor, resolveShell } from "../../agent/exec/shell.js";
import type { AgentSession } from "../../agent/loop.js";
import type { AgentService } from "../../agent/service/agent-service.js";
import type { Localized } from "../../agent/service/card-spec.js";
import { runUserShell } from "../../agent/service/shell.js";
import { readAppState } from "../../app/app-state.js";
import type { HostNotices } from "./host-notices.js";

export const SHELL_COPY = {
  chatOnly: { es: "Solo chat en esta carpeta: los comandos con ! no se ejecutan.", en: "Chat only in this folder: ! commands do not run." },
  webShellOff: {
    es: "Los comandos con ! desde el navegador están desactivados en Ajustes › Agente.",
    en: "! commands from the browser are turned off in Settings › Agent.",
  },
  notRun: { es: "El comando no se ejecutó.", en: "The command did not run." },
  empty: { es: "Escribe un comando después de !.", en: "Type a command after !." },
} as const satisfies Readonly<Record<string, Localized>>;

export interface WebShellDeps {
  readonly chatOnly: boolean;
  readonly service: AgentService;
  readonly session: () => AgentSession | undefined;
  /** app.json `shell` (the classifier's grammar follows the shell that runs the command). */
  readonly shellOverride: () => string | undefined;
  /** app.json `webShell`, read live. */
  readonly webShell: () => Promise<boolean>;
  readonly notices: HostNotices;
  /** What the next message tells the model about this output. */
  readonly noteForModel: (note: string) => void;
}

/** app.json `webShell` (D22), read now: unset means on. */
export async function webShellSetting(): Promise<boolean> {
  return (await readAppState()).webShell !== false;
}

/** Why a `!` may not run from the browser now, or undefined when it may. */
export async function shellRefusal(chatOnly: boolean, webShell: () => Promise<boolean>): Promise<Localized | undefined> {
  if (chatOnly) return SHELL_COPY.chatOnly;
  return (await webShell()) ? undefined : SHELL_COPY.webShellOff;
}

export async function runWebShell(command: string, deps: WebShellDeps): Promise<void> {
  const { service } = deps;
  const warn = (text: Localized): void => service.publish({ type: "info", tone: "warn", text });
  const refusal = await shellRefusal(deps.chatOnly, deps.webShell);
  if (refusal !== undefined) return warn(refusal);
  if (command === "") return warn(SHELL_COPY.empty);
  const session = deps.session();
  if (session === undefined) return warn(SHELL_COPY.notRun);
  const outcome = await runUserShell({
    command, executor: session.executor, redactor: session.redactor, chatOnly: deps.chatOnly,
    classifierShell: classifierShellFor(resolveShell({ override: deps.shellOverride() }).kind),
    activity: (work) => service.runActivity("shell", work),
  });
  if (outcome.kind === "chat-only") return warn(SHELL_COPY.chatOnly);
  if (outcome.kind === "not-run") return warn(SHELL_COPY.notRun);
  service.noteOutput(outcome.output);
  service.publish({ type: "shell-output", command: session.redactor.redact(command), output: outcome.output, sentToModel: outcome.note !== undefined, where: service.sandbox.current() !== undefined ? "sandbox" : "host" });
  deps.notices.shellRan(outcome.network);
  if (outcome.note !== undefined) deps.noteForModel(outcome.note);
}
