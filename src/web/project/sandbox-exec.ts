/**
 * "Ejecutar en el sandbox" and "Repetir: <último comando>" (web spec §2.5 exec/rerun, §7.2, P61, P62; the
 * TUI's `/sandbox ejecutar` and `/sandbox reejecutar`). The command runs with the `!` rule (shell.ts
 * runUserShell: 120 s, redacted, sent to the model only when plainly read-only) as the service's one
 * `shell` activity, and only inside the sandbox: the executor is the open sandbox's, checked again when
 * the activity starts, so a sandbox left meanwhile runs nothing (never the host). Like `!` from the
 * browser it is refused in chat-only and with `app.webShell` off (D22). The last command is kept for
 * Repetir; the panel shows it redacted.
 */
import { classifierShellFor, resolveShell } from "../../agent/exec/shell.js";
import type { AgentSession } from "../../agent/loop.js";
import type { AgentService } from "../../agent/service/agent-service.js";
import type { Localized } from "../../agent/service/card-spec.js";
import { runUserShell } from "../../agent/service/shell.js";

/** The longest command the panel sends (§2.5 SandboxExecBody). */
export const SANDBOX_EXEC_MAX_CHARS = 8_000;

export const SANDBOX_EXEC_COPY = {
  gone: { es: "El sandbox ya no está activo: el comando no se ejecutó.", en: "The sandbox is no longer on: the command did not run." },
  notRun: { es: "El comando no se ejecutó.", en: "The command did not run." },
} as const satisfies Readonly<Record<string, Localized>>;

export interface SandboxExecDeps {
  readonly service: AgentService;
  readonly session: () => AgentSession | undefined;
  /** app.json `shell` (the classifier's grammar follows the shell that runs it). */
  readonly shellOverride: () => string | undefined;
  /** What the next message tells the model about this output. */
  readonly noteForModel: (note: string) => void;
}

class SandboxGoneError extends Error {
  constructor() {
    super("sandbox left");
    this.name = "SandboxGoneError";
  }
}

/** Runs `command` in the open sandbox now (the caller checked that nothing else runs). */
export async function runInSandbox(command: string, deps: SandboxExecDeps): Promise<void> {
  const { service } = deps;
  const warn = (text: Localized): void => service.publish({ type: "info", tone: "warn", text });
  const executor = service.sandbox.current()?.executor;
  const session = deps.session();
  if (executor === undefined) return warn(SANDBOX_EXEC_COPY.gone);
  if (session === undefined) return warn(SANDBOX_EXEC_COPY.notRun);
  try {
    const outcome = await runUserShell({
      command, executor, redactor: session.redactor, chatOnly: false,
      classifierShell: classifierShellFor(resolveShell({ override: deps.shellOverride() }).kind),
      activity: (work) => service.runActivity("shell", (signal) => {
        // Checked again inside the activity: a switch that ran first must not leave this on the host.
        if (service.sandbox.current()?.executor !== executor) throw new SandboxGoneError();
        return work(signal);
      }),
    });
    if (outcome.kind !== "ran") return warn(SANDBOX_EXEC_COPY.notRun);
    service.noteOutput(outcome.output);
    service.publish({ type: "shell-output", command: session.redactor.redact(command), output: outcome.output, sentToModel: outcome.note !== undefined, where: "sandbox" });
    if (outcome.note !== undefined) deps.noteForModel(outcome.note);
  } catch (error: unknown) {
    warn(error instanceof SandboxGoneError ? SANDBOX_EXEC_COPY.gone : SANDBOX_EXEC_COPY.notRun);
  }
}
