/**
 * The sandbox routes (web spec §2.5, §7): availability, a project's sandbox state, enter (202: progress is
 * the `sandbox-progress` frames, Cancelar is the project's abort, the outcome an `info` line and `state`),
 * exit (the host mode it left), the live network switch (saved only when the sandbox took it), the copy's
 * diff (40 entries and a count), apply (the §7.5 review card; 409 `busy` while an activity runs) and reset
 * ("Empezar de cero": `confirm/sandbox-reset` when unapplied files would be lost), S9b's panel routes: one
 * command in the sandbox and its rerun (P61, P62; refused like `!` in chat-only and with webShell off), a
 * listed file's diff on the open review card by its index (P64), and "Apagar la VM" (P66: always a hub
 * `confirm/vm-stop` naming the other processes that use the VM; yes leaves every open sandbox, then
 * stops it). Entering with a previous
 * copy and no explicit `fresh` opens `confirm/sandbox-resume` first (202 `awaiting-consent`).
 * Every body is checked first (exit, apply and reset take an empty one); every refusal is an envelope error
 * in both languages; nothing here reads or writes the copy itself.
 */
import { fill, type Localized } from "../../agent/service/card-spec.js";
import { yesCancelCard } from "../../agent/service/cards-confirm.js";
import { SANDBOX_APPLY_COPY } from "../../agent/service/cards-sandbox.js";
import { SANDBOX_COPY } from "../../agent/service/copy-sandbox.js";
import { wireText } from "../../agent/service/detail-reveal.js";
import { redactValue } from "../../agent/service/event-redact.js";
import type { SandboxDeskState } from "../project/sandbox-desk.js";
import { PlaneError, requireValid, sendEnvelope, sendOk, WEB_SMALL_BODY_BYTES } from "../pipeline.js";
import type { WireLocalized } from "../protocol.js";
import { emptyBodySchema, projectPath } from "../schemas.js";
import { sandboxApplyDiffBodySchema, sandboxEnterBodySchema, sandboxExecBodySchema, sandboxNetworkBodySchema } from "../sandbox-schemas.js";
import type { ExecStart } from "../project/sandbox-desk.js";
import { askThenRun } from "./admin-common.js";
import { AUDIT_COMMAND_CHARS } from "./input-guard.js";
import {
  type SandboxApplyWire,
  type SandboxAvailabilityWire,
  type SandboxDiffWire,
  type SandboxEnterWire,
  type SandboxExecWire,
  type SandboxExitWire,
  type SandboxFileDiffWire,
  type SandboxResetWire,
  type SandboxStateWire,
} from "../sandbox-wire.js";
import type { LiveProject } from "../live-project.js";
import { isParallelRoot } from "../project/parallel-guard.js";
import { liveProject, visitProject } from "./project-access.js";
import type { RouteContext, RouteSpec } from "./types.js";

export const SANDBOX_ROUTE_COPY = {
  busy: { es: "Hay algo en marcha. Espera a que termine o páralo, y vuelve a intentarlo.", en: "Something is running. Wait for it to finish or stop it, then try again." },
  closed: { es: "El proyecto se está cerrando.", en: "The project is closing." },
  notOpen: { es: "El sandbox no está activo en este proyecto.", en: "The sandbox is not on in this project." },
  sandboxBusy: {
    es: "No se pudo confirmar que no hay nada ejecutándose en el sandbox. Espera a que termine el comando en curso (o detenlo) y vuelve a intentarlo.",
    en: "Could not confirm that nothing is running in the sandbox. Wait for the running command to finish (or stop it) and try again.",
  },
  webShellOff: { es: "Los comandos desde el navegador están desactivados en Ajustes › Agente.", en: "Commands from the browser are turned off in Settings › Agent." },
  resumePending: {
    es: "Responde primero a la pregunta de la copia del sandbox (seguir con ella o empezar de cero); después ejecuta el comando.",
    en: "Answer the sandbox copy question first (continue with it or start from scratch); then run the command.",
  },
  noCommand: { es: "Aún no hay comando para repetir. Ejecuta uno en el sandbox primero.", en: "No command to repeat yet. Run one in the sandbox first." },
  chatOnlyExec: { es: "Solo chat en esta carpeta: no hay sandbox.", en: "Chat only in this folder: there is no sandbox." },
  noReviewFile: { es: "Ese archivo ya no está en una revisión abierta.", en: "That file is no longer in an open review." },
} as const satisfies Record<string, WireLocalized>;

export const VM_STOP_COPY = {
  title: { es: "¿Apagar la VM del sandbox?", en: "Stop the sandbox VM?" },
  body: { es: "Los sandbox abiertos vuelven a tu ordenador. La copia de cada proyecto se conserva; la próxima vez la VM tarda un poco más en arrancar.", en: "Open sandboxes go back to your computer. Each project's copy is kept; next time the VM takes a little longer to start." },
  users: { es: "Otros procesos de freevibe usan la VM ahora (PID {p}): también pierden su sandbox.", en: "Other freevibe processes use the VM now (PID {p}): they lose their sandbox too." },
  stopped: { es: "VM del sandbox detenida.", en: "Sandbox VM stopped." },
  failed: { es: "No se pudo detener la VM del sandbox.", en: "Could not stop the sandbox VM." },
  busy: { es: "No se ha apagado la VM: un proyecto sigue trabajando en su sandbox. Espera a que termine y vuelve a intentarlo.", en: "The VM was not stopped: a project is still working in its sandbox. Wait for it to finish and try again." },
} as const satisfies Record<string, Localized>;

const VM_STATES: ReadonlySet<string> = new Set(["running", "stopped", "not-initialized"]);

const refusedBusy = (): PlaneError => new PlaneError(409, "busy", SANDBOX_ROUTE_COPY.busy);

function stateWire(state: SandboxDeskState): SandboxStateWire {
  const last = state.last;
  return {
    on: state.on, opening: state.opening, existingCopy: state.existingCopy, chatOnly: state.chatOnly,
    ...(state.network !== undefined ? { network: state.network } : {}),
    ...(last === undefined ? {} : { last: last.status === "failed" ? { status: "failed", kind: last.failure.kind, text: last.text } : last }),
    ...(state.tier !== undefined ? { tier: state.tier } : {}),
    ...(state.grade !== undefined ? { grade: state.grade } : {}),
    ...(state.lastCommand !== undefined ? { lastCommand: state.lastCommand } : {}),
  };
}

async function availability(context: RouteContext): Promise<void> {
  const features = await context.services.features();
  const vm = await context.services.sandboxVm.status().catch(() => ({ status: "unavailable" }));
  const wire: SandboxAvailabilityWire = {
    engine: features.sandboxEngine,
    vm: (VM_STATES.has(vm.status) ? vm.status : "unavailable") as SandboxAvailabilityWire["vm"],
    // Whether internet is actually granted is decided when it is asked for (fail closed, §7.4).
    canGoOnline: features.sandboxEngine !== "none",
    platform: process.platform,
    arch: process.arch,
  };
  sendOk(context.res, wire);
}

async function state(context: RouteContext): Promise<void> {
  const project = await visitProject(context);
  sendOk<SandboxStateWire>(context.res, stateWire(await project.session.sandbox.state()));
}

async function enter(context: RouteContext): Promise<void> {
  const body = requireValid(sandboxEnterBodySchema, context.body);
  const project = await visitProject(context);
  project.touch();
  if(isParallelRoot(project.root)) throw new PlaneError(409,"refused",{es:"Vuelve al proyecto original para usar un entorno aislado.",en:"Return to the original project to use a sandbox."});
  const started = await project.session.sandbox.enter(body);
  if (started.status === "refused") {
    if (started.reason === "chat-only") throw new PlaneError(409, "refused", SANDBOX_COPY.requiresProject);
    if (started.reason === "closed") throw new PlaneError(409, "refused", SANDBOX_ROUTE_COPY.closed);
    throw refusedBusy();
  }
  const data: SandboxEnterWire = started.status === "awaiting-consent" ? { accepted: "awaiting-consent", promptId: started.promptId } : { accepted: started.status };
  sendEnvelope(context.res, 202, { ok: true, data });
}

async function exit(context: RouteContext): Promise<void> {
  requireValid(emptyBodySchema, context.body);
  const project = liveProject(context);
  const left = await project.session.sandbox.exit();
  if (left.status === "not-open") throw new PlaneError(409, "refused", SANDBOX_ROUTE_COPY.notOpen);
  if (left.status === "refused") throw left.reason === "busy" ? refusedBusy() : new PlaneError(409, "refused", SANDBOX_ROUTE_COPY.closed);
  sendOk<SandboxExitWire>(context.res, { mode: left.mode });
}

async function network(context: RouteContext): Promise<void> {
  const body = requireValid(sandboxNetworkBodySchema, context.body);
  const project = liveProject(context);
  const changed = await project.session.sandbox.setNetwork(body.network);
  switch (changed.status) {
    case "applied": sendOk(context.res, { network: changed.network }); return;
    case "not-open": throw new PlaneError(409, "refused", SANDBOX_ROUTE_COPY.notOpen);
    case "refused": throw changed.reason === "busy" ? refusedBusy() : new PlaneError(409, "refused", SANDBOX_ROUTE_COPY.closed);
    // Fail closed: the sandbox kept its network and nothing was saved.
    case "network-refused": throw new PlaneError(409, "refused", body.network === "online" ? SANDBOX_COPY.offline : SANDBOX_COPY.networkUnchanged);
  }
}

async function diff(context: RouteContext): Promise<void> {
  const project = liveProject(context);
  const result = await project.session.sandbox.diff();
  if (result.status === "not-open") throw new PlaneError(409, "refused", SANDBOX_ROUTE_COPY.notOpen);
  if (result.status === "sandbox-busy") throw new PlaneError(409, "busy", SANDBOX_ROUTE_COPY.sandboxBusy);
  // Paths keep their bidi characters spelled ⟨U+…⟩, like the cards' (S9a-R2-04); others are redacted and stripped.
  const redactor = { redact: (text: string): string => project.session.redact(text) };
  sendOk<SandboxDiffWire>(context.res, { entries: result.entries.map((entry) => ({ ...entry, path: wireText(entry.path, redactor) })), total: result.total });
}

function execAnswer(context: RouteContext, started: ExecStart): void {
  if (started.status === "refused") {
    switch (started.reason) {
      case "busy": throw refusedBusy();
      case "resume-pending": throw new PlaneError(409, "busy", SANDBOX_ROUTE_COPY.resumePending);
      case "closed": throw new PlaneError(409, "refused", SANDBOX_ROUTE_COPY.closed);
      case "chat-only": throw new PlaneError(409, "refused", SANDBOX_ROUTE_COPY.chatOnlyExec);
      case "web-shell-off": throw new PlaneError(403, "forbidden", SANDBOX_ROUTE_COPY.webShellOff);
      case "no-command": throw new PlaneError(409, "refused", SANDBOX_ROUTE_COPY.noCommand);
    }
  }
  sendEnvelope(context.res, 202, { ok: true, data: { accepted: started.status === "started" ? "run" : "entering" } satisfies SandboxExecWire });
}

/** SC-18, D22: every exec and rerun from the browser, run or refused, is an audit line with the command redacted. */
async function auditExec(context: RouteContext, project: LiveProject, started: ExecStart, via: "exec" | "rerun"): Promise<void> {
  const command = project.session.redact(started.command ?? "").slice(0, AUDIT_COMMAND_CHARS);
  if (started.status === "refused") await context.services.audit.write("sandbox.exec.refused", { pid: project.pid, command, via, reason: started.reason });
  else await context.services.audit.write("sandbox.exec", { pid: project.pid, command, via });
}

async function exec(context: RouteContext): Promise<void> {
  const { command } = requireValid(sandboxExecBodySchema, context.body);
  const project = await visitProject(context);
  project.touch();
  const started = await project.session.sandbox.exec(command);
  await auditExec(context, project, started, "exec");
  execAnswer(context, started);
}

async function rerun(context: RouteContext): Promise<void> {
  requireValid(emptyBodySchema, context.body);
  const project = await visitProject(context);
  project.touch();
  const started = await project.session.sandbox.rerun();
  await auditExec(context, project, started, "rerun");
  execAnswer(context, started);
}

async function applyDiff(context: RouteContext): Promise<void> {
  const { promptId, index } = requireValid(sandboxApplyDiffBodySchema, context.body);
  const project = liveProject(context);
  const found = await project.session.sandbox.applyDiff(promptId, index);
  if (found.status === "not-found") throw new PlaneError(404, "not-found", SANDBOX_ROUTE_COPY.noReviewFile);
  if (found.status === "sandbox-busy") throw new PlaneError(409, "busy", SANDBOX_ROUTE_COPY.sandboxBusy);
  // The diff is the copy's text: redacted like every wire string; its path keeps bidi spelled like the card's.
  const redactor = { redact: (text: string): string => context.services.redact(project.session.redact(text)) };
  // Each line keeps its bidi and isolate controls spelled ⟨U+…⟩ too (S9B-R1-03): the shown line is the written one.
  const wire: SandboxFileDiffWire = found.status === "ok"
    ? { status: "ok", diff: redactValue({ ...found.diff, path: wireText(found.diff.path, redactor), lines: found.diff.lines.map((line) => ({ ...line, text: wireText(line.text, redactor) })) }, redactor) }
    : { status: "unavailable", path: wireText(found.path, redactor), reason: found.reason };
  sendOk<SandboxFileDiffWire>(context.res, wire);
}

/** `confirm/vm-stop` (P66): always asks, naming the other processes using the VM; yes leaves every open sandbox first. */
async function vmStop(context: RouteContext): Promise<void> {
  requireValid(emptyBodySchema, context.body);
  const { services } = context;
  const others = await services.sandboxVm.users().catch(() => []);
  const body = [VM_STOP_COPY.body, ...(others.length > 0 ? [fill(VM_STOP_COPY.users, { p: others.map((user) => String(user.pid)).join(", ") })] : [])];
  askThenRun(context.res, services, { kind: "confirm/vm-stop", card: yesCancelCard(VM_STOP_COPY.title, body, "careful"), action: "sandbox-vm-stop", target: "vm" }, async () => {
    const live = services.hub.liveProjects();
    const tell = (tone: "ok" | "warn" | "error", text: Localized): void => {
      for (const project of live) project.session.service.publish({ type: "info", tone, text });
    };
    // A project still working in its sandbox keeps the VM up, and no other project leaves (S9B-R1-07).
    if (live.some((project) => project.session.service.sandbox.network() !== undefined && project.session.service.activity() !== undefined)) {
      tell("warn", VM_STOP_COPY.busy);
      return;
    }
    // Every sandbox leaves first; one that still cannot (it started working meanwhile) keeps the VM up.
    const left = await Promise.all(live.map((project) => project.session.sandbox.exit().then((outcome) => outcome.status !== "refused", () => false)));
    if (left.includes(false)) {
      tell("warn", VM_STOP_COPY.busy);
      return;
    }
    const stopped = await services.sandboxVm.stop().catch(() => false);
    tell(stopped ? "ok" : "error", stopped ? VM_STOP_COPY.stopped : VM_STOP_COPY.failed);
  });
}

async function apply(context: RouteContext): Promise<void> {
  requireValid(emptyBodySchema, context.body);
  const project = liveProject(context);
  const outcome = await project.session.sandbox.apply();
  switch (outcome.status) {
    case "awaiting-consent": sendOk<SandboxApplyWire>(context.res, { status: "awaiting-consent", promptId: outcome.promptId }); return;
    case "empty": sendOk<SandboxApplyWire>(context.res, { status: "empty" }); return;
    case "not-open": throw new PlaneError(409, "refused", SANDBOX_ROUTE_COPY.notOpen);
    case "sandbox-busy": throw new PlaneError(409, "busy", SANDBOX_ROUTE_COPY.sandboxBusy);
    case "refused": throw outcome.reason === "busy" ? new PlaneError(409, "busy", SANDBOX_APPLY_COPY.busy) : new PlaneError(409, "refused", SANDBOX_ROUTE_COPY.closed);
  }
}

async function reset(context: RouteContext): Promise<void> {
  requireValid(emptyBodySchema, context.body);
  const project = liveProject(context);
  const started = await project.session.sandbox.reset();
  if (started.status === "refused") throw started.reason === "busy" ? refusedBusy() : new PlaneError(409, "refused", SANDBOX_ROUTE_COPY.closed);
  const data: SandboxResetWire = started.status === "none" ? { status: "none" } : started.promptId !== undefined ? { status: "awaiting-consent", promptId: started.promptId } : { status: "started" };
  sendOk(context.res, data);
}

export const SANDBOX_ROUTES: readonly RouteSpec[] = [
  { method: "GET", path: "/app/api/sandbox/availability", access: "session", handle: availability },
  { method: "GET", path: projectPath("sandbox"), access: "session", handle: state },
  { method: "POST", path: projectPath("sandbox/enter"), access: "session", bodyLimit: WEB_SMALL_BODY_BYTES, handle: enter },
  { method: "POST", path: projectPath("sandbox/exit"), access: "session", bodyLimit: WEB_SMALL_BODY_BYTES, handle: exit },
  { method: "PUT", path: projectPath("sandbox/network"), access: "session", bodyLimit: WEB_SMALL_BODY_BYTES, handle: network },
  { method: "GET", path: projectPath("sandbox/diff"), access: "session", handle: diff },
  { method: "POST", path: projectPath("sandbox/apply"), access: "session", bodyLimit: WEB_SMALL_BODY_BYTES, handle: apply },
  { method: "POST", path: projectPath("sandbox/reset"), access: "session", bodyLimit: WEB_SMALL_BODY_BYTES, handle: reset },
  { method: "POST", path: projectPath("sandbox/exec"), access: "session", bodyLimit: WEB_SMALL_BODY_BYTES, handle: exec },
  { method: "POST", path: projectPath("sandbox/rerun"), access: "session", bodyLimit: WEB_SMALL_BODY_BYTES, handle: rerun },
  { method: "POST", path: projectPath("sandbox/apply/diff"), access: "session", bodyLimit: WEB_SMALL_BODY_BYTES, handle: applyDiff },
  { method: "POST", path: "/app/api/sandbox/vm/stop", access: "session", bodyLimit: WEB_SMALL_BODY_BYTES, handle: vmStop },
];
