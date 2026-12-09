import { CONFIRM_COPY } from "../../agent/service/copy.js";
import {
  diffSandboxWorkspace,
  existingSandboxCopy,
  resetProjectSandbox,
  sandboxVmStatus,
  stopPersistentSandboxVm,
  type QuietSandboxCopy,
  type SandboxDiffEntry,
} from "../../agent/sandbox/manager.js";
import { ui, uiFormat, type SafeText } from "../../lib/safe-text.js";
import type { AppState } from "../app-state.js";
import type { AppController } from "../controller.js";
import { count, label as safeLabel } from "../views/format.js";
import { sandboxBusy, sandboxInUse } from "../views/in-use.js";
import { confirm, select, type DialogApp } from "./dialogs.js";

/**
 * /sandbox: the persistent sandbox VM and its working copy of the project. Every subcommand has an
 * English and a Spanish name; an unknown one prints the usage instead of guessing.
 */

type Network = AppState["sandboxNetwork"];

/** The part of the app /sandbox uses, so tests can drive it with fakes. */
export type SandboxApp = DialogApp & Pick<AppController, "root" | "commit" | "enterSandbox" | "exitSandbox" | "shell" | "sandboxState" | "lastSandboxCommand" | "noteProjectChanged" | "reviewSandboxApply"> & Partial<Pick<AppController, "projectWritesSettled">> & {
  readonly state: Pick<AppState, "sandboxNetwork">;
  readonly sandboxSession: { readonly executor: QuietSandboxCopy } | undefined;
};

export interface SandboxDeps {
  readonly saveNetwork: (network: Network) => Promise<void>;
  readonly diff?: typeof diffSandboxWorkspace;
  readonly reset?: typeof resetProjectSandbox;
  readonly existingCopy?: typeof existingSandboxCopy;
  readonly vmStatus?: typeof sandboxVmStatus;
  readonly stopVm?: typeof stopPersistentSandboxVm;
}

/** The subcommand names moved to the shared service (slash-dispatch.ts); re-exported for one release. */
export { sandboxActionFor } from "../../agent/service/slash-dispatch.js";
import { sandboxActionFor } from "../../agent/service/slash-dispatch.js";

/** Files listed under the reset question before "+N more". */
const RESET_PREVIEW = 10;

export function sandboxUsage(): SafeText {
  return ui({
    en: "Usage: /sandbox [enter | exit | status | net online|offline | exec <command> | rerun | diff | apply | reset | vm-stop]",
    es: "Uso: /sandbox [entrar | salir | estado | red online|offline | ejecutar <comando> | reejecutar | cambios | aplicar | reiniciar | parar-vm]",
  });
}

function diffLine(entry: SandboxDiffEntry): SafeText {
  return uiFormat({ en: "  {k} {p} ({b} B)", es: "  {k} {p} ({b} B)" }, { k: safeLabel(entry.kind, 10), p: safeLabel(entry.path, 100), b: count(entry.bytes) });
}

/** The open sandbox copy, or a hint to open one first. */
function openCopy(app: SandboxApp): QuietSandboxCopy | undefined {
  const copy = app.sandboxSession?.executor;
  if (copy === undefined) app.commit(ui({ en: "Enter sandbox first with /sandbox enter.", es: "Entra primero en el sandbox con /sandbox entrar." }));
  return copy;
}

/**
 * The diff of the open copy, read only while nothing in the VM can write it (S1 review R2-01); `undefined`
 * (with the reason printed) when the sandbox cannot be confirmed quiet.
 */
async function quietDiff(app: SandboxApp, deps: SandboxDeps, copy: QuietSandboxCopy): Promise<SandboxDiffEntry[] | undefined> {
  const held = await copy.whileQuiescent(() => (deps.diff ?? diffSandboxWorkspace)(app.root, copy.root));
  if (held.ok) return held.value;
  app.commit(sandboxBusy());
  return undefined;
}

async function status(app: SandboxApp, deps: SandboxDeps): Promise<void> {
  const vm = await (deps.vmStatus ?? sandboxVmStatus)();
  const state = app.sandboxState();
  app.commit(uiFormat({ en: "Sandbox session: {s} · VM ({h}): {v}", es: "Sesión sandbox: {s} · VM ({h}): {v}" }, {
    s: state ? safeLabel(state, 16) : ui({ en: "off (host)", es: "inactiva (host)" }),
    h: safeLabel(vm.colimaHome, 60),
    v: safeLabel(vm.status, 24),
  }));
}

async function exit(app: SandboxApp): Promise<void> {
  if (!app.sandboxSession) {
    app.commit(ui({ en: "No sandbox is open; you are already in host mode.", es: "No hay ningún sandbox abierto; ya estás en modo host." }));
    return;
  }
  await app.exitSandbox();
  app.commit(ui({ en: "Returned to host mode (persistent VM kept warm).", es: "Vuelto al modo host (la VM persistente se mantiene lista)." }));
}

async function network(app: SandboxApp, value: string, deps: SandboxDeps): Promise<void> {
  const mode = value.toLowerCase();
  if (mode !== "online" && mode !== "offline") {
    app.commit(ui({ en: "Use /sandbox net online or /sandbox net offline.", es: "Usa /sandbox red online o /sandbox red offline." }));
    return;
  }
  // Apply first and save only what really took effect (the controller explains a refusal).
  if (app.sandboxSession && !(await app.enterSandbox({ network: mode }))) return;
  await deps.saveNetwork(mode);
  app.commit(uiFormat({ en: "Sandbox network set to {m}.", es: "Red del sandbox configurada en {m}." }, { m: safeLabel(mode, 12) }));
}

async function exec(app: SandboxApp, action: "exec" | "rerun", value: string): Promise<void> {
  const command = action === "rerun" ? (value || app.lastSandboxCommand) : value;
  if (!command) {
    app.commit(ui({ en: "No command to run yet. Use /sandbox exec <command>.", es: "Aún no hay comando para reejecutar. Usa /sandbox ejecutar <comando>." }));
    return;
  }
  if (!app.sandboxSession && !(await app.enterSandbox())) return;
  await app.shell(command);
}

async function diff(app: SandboxApp, deps: SandboxDeps): Promise<void> {
  const copy = openCopy(app);
  if (copy === undefined) return;
  const diffs = await quietDiff(app, deps, copy);
  if (diffs === undefined) return;
  if (diffs.length === 0) {
    app.commit(ui({ en: "Sandbox matches the host project (no pending changes).", es: "El sandbox coincide con el proyecto (sin cambios pendientes)." }));
    return;
  }
  app.commit(...diffs.slice(0, 40).map(diffLine));
}

/**
 * /sandbox aplicar: the same review and card as the web (§7.5, F5). The service reviews the copy while
 * nothing runs in the VM, prints every blocked and flagged file with its reasons above
 * `confirm/sandbox-apply`, applies only what the answer chose (checked against the hashes shown), notes
 * the ChangeTracker before the first write (F2), and reports "Aplicados · omitidos" with one line per skip.
 */
async function apply(app: SandboxApp): Promise<void> {
  const outcome = await app.reviewSandboxApply();
  switch (outcome.status) {
    case "not-open":
      app.commit(ui({ en: "Enter sandbox first with /sandbox enter.", es: "Entra primero en el sandbox con /sandbox entrar." }));
      return;
    case "empty":
      app.commit(ui({ en: "No changes to apply.", es: "No hay cambios que aplicar." }));
      return;
    case "sandbox-busy":
    case "refused":
      app.commit(sandboxBusy());
      return;
    case "awaiting-consent":
      await outcome.done;
      return;
  }
}

/**
 * Deletes the sandbox copy. The copy holds every edit the agent made in the sandbox, so unapplied
 * changes are counted first (open or closed copy) and the question preselects Cancel.
 */
async function reset(app: SandboxApp, deps: SandboxDeps): Promise<void> {
  const copy = app.sandboxSession?.executor.root ?? await (deps.existingCopy ?? existingSandboxCopy)(app.root);
  const diffs = copy ? await (deps.diff ?? diffSandboxWorkspace)(app.root, copy) : [];
  if (diffs.length > 0) {
    // The files that could still be applied, the advice for them, then the deletion line and the deleted
    // files it introduces (deletions are never applied), as the web's card (S9a-R1-09).
    const deleted = diffs.filter((entry) => entry.kind === "deleted");
    const files = diffs.filter((entry) => entry.kind !== "deleted");
    const shownFiles = files.slice(0, RESET_PREVIEW);
    const shownDeleted = deleted.slice(0, RESET_PREVIEW - shownFiles.length);
    const hidden = diffs.length - shownFiles.length - shownDeleted.length;
    // The notes are sandboxResetNotes' (cards-confirm.ts), from the copy consts so ui() gets literals.
    const body = [
      ...shownFiles.map(diffLine),
      ...(files.length > 0 ? [ui(CONFIRM_COPY.sandboxResetBody)] : []),
      ...(deleted.length > 0 ? [uiFormat(CONFIRM_COPY.sandboxResetDeleted, { n: count(deleted.length) })] : []),
      ...shownDeleted.map(diffLine),
      ...(hidden > 0 ? [uiFormat(CONFIRM_COPY.sandboxResetMore, { n: count(hidden) })] : []),
    ];
    const title = diffs.length === 1 ? ui(CONFIRM_COPY.sandboxResetTitleOne) : uiFormat(CONFIRM_COPY.sandboxResetTitle, { n: count(diffs.length) });
    if (!await confirm(app, title, body)) {
      app.commit(ui({ en: "Sandbox copy kept.", es: "Copia del sandbox conservada." }));
      return;
    }
  }
  await app.exitSandbox();
  const reset = await (deps.reset ?? resetProjectSandbox)(app.root);
  // RF-5: another window has this copy open; deleting it would break that session.
  if (!reset.ok) {
    app.commit(sandboxInUse());
    return;
  }
  app.commit(ui({ en: "Sandbox workspace copy reset.", es: "Copia de trabajo del sandbox reiniciada." }));
}

async function stopVm(app: SandboxApp, deps: SandboxDeps): Promise<void> {
  await app.exitSandbox();
  const ok = await (deps.stopVm ?? stopPersistentSandboxVm)();
  app.commit(ok ? ui({ en: "Persistent sandbox VM stopped.", es: "VM del sandbox detenida." }) : ui({ en: "Could not stop sandbox VM.", es: "No se pudo detener la VM del sandbox." }));
}

async function picker(app: SandboxApp, deps: SandboxDeps): Promise<void> {
  const picked = await select(app, ui({ en: "Persistent Sandbox VM", es: "VM Sandbox Persistente" }), [
    ...(!app.sandboxSession
      ? [{ label: ui({ en: "Enter persistent sandbox (online, auto-exec)", es: "Entrar al sandbox persistente (online, auto-ejecución)" }), value: "enter" }]
      : [
          { label: ui({ en: "Re-run last command in sandbox", es: "Reejecutar último comando en sandbox" }), value: "rerun" },
          { label: ui({ en: "View diff vs host project", es: "Ver diferencias vs proyecto" }), value: "diff" },
          { label: ui({ en: "Apply sandbox changes to project", es: "Aplicar cambios del sandbox al proyecto" }), value: "apply" },
          { label: ui({ en: "Exit sandbox back to host", es: "Salir del sandbox al host" }), value: "exit" },
        ]),
    { label: ui({ en: "Toggle network (online / offline)", es: "Cambiar red (online / offline)" }), value: "toggle-net" },
    { label: ui({ en: "VM & sandbox status", es: "Estado de VM y sandbox" }), value: "status" },
    { label: ui({ en: "Reset project sandbox copy", es: "Reiniciar copia del sandbox" }), value: "reset" },
    { label: ui({ en: "Stop persistent VM", es: "Detener VM persistente" }), value: "vm-stop" },
  ]);
  if (!picked) return;
  if (picked === "toggle-net") await sandboxCommand(app, `net ${app.state.sandboxNetwork === "online" ? "offline" : "online"}`, deps);
  else await sandboxCommand(app, picked, deps);
}

export async function sandboxCommand(app: SandboxApp, arg: string, deps: SandboxDeps): Promise<void> {
  const [sub = "", ...rest] = arg.trim().split(/\s+/u);
  const value = rest.join(" ");
  if (sub === "") return picker(app, deps);
  const action = sandboxActionFor(sub);
  switch (action) {
    case "status": return status(app, deps);
    case "enter": {
      const ok = await app.enterSandbox({ network: app.state.sandboxNetwork });
      if (ok) app.commit(ui({ en: "Entered persistent sandbox VM. Commands & edits run isolated with internet package access.", es: "Sesión en VM sandbox persistente activada. Ediciones y comandos corren aislados con acceso a internet." }));
      return;
    }
    case "exit": return exit(app);
    case "net": return network(app, value, deps);
    case "exec": case "rerun": return exec(app, action, value);
    case "diff": return diff(app, deps);
    case "apply": return apply(app);
    case "reset": return reset(app, deps);
    case "vm-stop": return stopVm(app, deps);
    case undefined: app.commit(sandboxUsage()); return;
  }
}
