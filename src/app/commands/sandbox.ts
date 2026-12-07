import {
  applySandboxWorkspace,
  diffSandboxWorkspace,
  existingSandboxCopy,
  resetProjectSandbox,
  sandboxVmStatus,
  stopPersistentSandboxVm,
  type SandboxDiffEntry,
} from "../../agent/sandbox/manager.js";
import { ui, uiFormat, type SafeText } from "../../lib/safe-text.js";
import type { AppState } from "../app-state.js";
import type { AppController } from "../controller.js";
import { count, label as safeLabel } from "../views/format.js";
import { confirm, select, type DialogApp } from "./dialogs.js";

/**
 * /sandbox: the persistent sandbox VM and its working copy of the project. Every subcommand has an
 * English and a Spanish name; an unknown one prints the usage instead of guessing.
 */

type Network = AppState["sandboxNetwork"];

/** The part of the app /sandbox uses, so tests can drive it with fakes. */
export type SandboxApp = DialogApp & Pick<AppController, "root" | "commit" | "enterSandbox" | "exitSandbox" | "shell" | "sandboxState" | "lastSandboxCommand" | "noteProjectChanged"> & {
  readonly state: Pick<AppState, "sandboxNetwork">;
  readonly sandboxSession: { readonly executor: { readonly root: string } } | undefined;
};

export interface SandboxDeps {
  readonly saveNetwork: (network: Network) => Promise<void>;
  readonly diff?: typeof diffSandboxWorkspace;
  readonly apply?: typeof applySandboxWorkspace;
  readonly reset?: typeof resetProjectSandbox;
  readonly existingCopy?: typeof existingSandboxCopy;
  readonly vmStatus?: typeof sandboxVmStatus;
  readonly stopVm?: typeof stopPersistentSandboxVm;
}

type Action = "status" | "enter" | "exit" | "net" | "exec" | "rerun" | "diff" | "apply" | "reset" | "vm-stop";

const ACTIONS: Readonly<Record<string, Action>> = {
  status: "status", estado: "status",
  enter: "enter", start: "enter", entrar: "enter", iniciar: "enter",
  exit: "exit", salir: "exit", host: "exit",
  net: "net", red: "net",
  exec: "exec", ejecutar: "exec",
  rerun: "rerun", reejecutar: "rerun",
  diff: "diff", cambios: "diff",
  apply: "apply", aplicar: "apply",
  reset: "reset", reiniciar: "reset",
  "vm-stop": "vm-stop", "parar-vm": "vm-stop",
};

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

/** The open sandbox copy's folder, or a hint to open one first. */
function openCopy(app: SandboxApp): string | undefined {
  const copy = app.sandboxSession?.executor.root;
  if (copy === undefined) app.commit(ui({ en: "Enter sandbox first with /sandbox enter.", es: "Entra primero en el sandbox con /sandbox entrar." }));
  return copy;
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
  const diffs = await (deps.diff ?? diffSandboxWorkspace)(app.root, copy);
  if (diffs.length === 0) {
    app.commit(ui({ en: "Sandbox matches the host project (no pending changes).", es: "El sandbox coincide con el proyecto (sin cambios pendientes)." }));
    return;
  }
  app.commit(...diffs.slice(0, 40).map(diffLine));
}

async function apply(app: SandboxApp, deps: SandboxDeps): Promise<void> {
  const copy = openCopy(app);
  if (copy === undefined) return;
  const diffs = await (deps.diff ?? diffSandboxWorkspace)(app.root, copy);
  if (diffs.length === 0) {
    app.commit(ui({ en: "No changes to apply.", es: "No hay cambios que aplicar." }));
    return;
  }
  if (!await confirm(app, uiFormat({ en: "Apply {n} changed file(s) from sandbox to your project?", es: "¿Aplicar {n} archivo(s) modificados del sandbox a tu proyecto?" }, { n: count(diffs.length) }))) return;
  // The copy holds what the AI wrote in the sandbox (maybe in an earlier run): once any of it reaches the
  // project, Auto on the host asks before the next test or build (review R3). A copy that fails half way
  // may already have written some files.
  let res: Awaited<ReturnType<typeof applySandboxWorkspace>>;
  try {
    res = await (deps.apply ?? applySandboxWorkspace)(app.root, copy);
  } catch (error: unknown) {
    app.noteProjectChanged();
    throw error;
  }
  if (res.applied.length > 0) app.noteProjectChanged();
  app.commit(uiFormat({ en: "Applied: {a} · skipped: {s}", es: "Aplicados: {a} · omitidos: {s}" }, { a: count(res.applied.length), s: count(res.skipped.length) }));
}

/**
 * Deletes the sandbox copy. The copy holds every edit the agent made in the sandbox, so unapplied
 * changes are counted first (open or closed copy) and the question preselects Cancel.
 */
async function reset(app: SandboxApp, deps: SandboxDeps): Promise<void> {
  const copy = app.sandboxSession?.executor.root ?? await (deps.existingCopy ?? existingSandboxCopy)(app.root);
  const diffs = copy ? await (deps.diff ?? diffSandboxWorkspace)(app.root, copy) : [];
  if (diffs.length > 0) {
    const hidden = diffs.length - RESET_PREVIEW;
    const body = [
      ...diffs.slice(0, RESET_PREVIEW).map(diffLine),
      ...(hidden > 0 ? [uiFormat({ en: "  +{n} more", es: "  +{n} más" }, { n: count(hidden) })] : []),
      ui({ en: "Apply them first with /sandbox apply to keep them.", es: "Aplícalos antes con /sandbox aplicar para conservarlos." }),
    ];
    const title = uiFormat({ en: "Reset the sandbox copy? {n} unapplied file(s) will be lost.", es: "¿Reiniciar la copia del sandbox? Se perderán {n} archivos sin aplicar." }, { n: count(diffs.length) });
    if (!await confirm(app, title, body)) {
      app.commit(ui({ en: "Sandbox copy kept.", es: "Copia del sandbox conservada." }));
      return;
    }
  }
  await app.exitSandbox();
  await (deps.reset ?? resetProjectSandbox)(app.root);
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
  const name = sub.toLowerCase();
  const action = Object.hasOwn(ACTIONS, name) ? ACTIONS[name] : undefined;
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
    case "apply": return apply(app, deps);
    case "reset": return reset(app, deps);
    case "vm-stop": return stopVm(app, deps);
    case undefined: app.commit(sandboxUsage()); return;
  }
}
