/**
 * The web's sandbox switch and panel for one project (web spec §2.5, §7.1, §7.2, §7.4), over the
 * service's SandboxControl (the same enter, exit, network and apply rules as the TUI):
 *  - enter starts the service's `sandbox-open` activity and answers at once (202); its progress is the
 *    `sandbox-progress` frames, Cancelar is the project's abort, and the outcome is kept for `state()` and
 *    published as an `info` line to every client (failure sentence §7.3, in-use, network fail closed);
 *  - exit answers the host mode it left the session in (`hostModeAfterSandbox`) and tells every client so as
 *    an `info` line, "Has vuelto a tu ordenador · modo X" (P58);
 *  - the network applies live and is saved only when the sandbox took it (fail closed, §7.4), then every
 *    client is told, "Red del sandbox configurada: con internet" (the TUI's confirmation);
 *  - the diff is read inside the copy's quiescence hold; the panel shows 40 entries and a count;
 *  - apply is the §7.5 review card (sandbox-apply.ts), refused while an activity runs, and cancelled when a
 *    turn or a command starts before its answer (§7.5 step 1); each listed file's diff is read by the card's
 *    index (sandbox-file-diff.ts, P64);
 *  - exec and rerun run one command inside the sandbox (sandbox-exec.ts), entering first when it is off
 *    (P61, P62); the panel lists the copy's changes with their review group (P63) and the isolation facts.
 * Nothing here invents a value: every field comes from the open sandbox, the copy on disk or the outcome.
 */
import { readTreeFileNoFollow } from "../../agent/sandbox/copy-read.js";
import { diffSandboxWorkspace, existingSandboxCopy, type SandboxDiffEntry } from "../../agent/sandbox/manager.js";
import { reviewSandboxChanges, type ApplyGroup } from "../../agent/sandbox/review/apply-review.js";
import type { SandboxFailure } from "../../agent/sandbox/types.js";
import type { AgentService } from "../../agent/service/agent-service.js";
import { fill, type Localized } from "../../agent/service/card-spec.js";
import { SANDBOX_COPY, sandboxFailureText } from "../../agent/service/copy-sandbox.js";
import type { ApplyReviewOutcome } from "../../agent/service/sandbox-apply.js";
import type { ResetStart } from "../../agent/service/sandbox-copy-actions.js";
import type { EnterOutcome, EnterRequest, ExitOutcome, NetworkOutcome, SandboxNetwork } from "../../agent/service/sandbox-switch.js";
import type { PermissionMode } from "../../agent/types.js";
import { runInSandbox, type SandboxExecDeps } from "./sandbox-exec.js";
import { applyFileDiff, reviewEntryOf, type ApplyFileDiff } from "./sandbox-file-diff.js";

/** Entries the panel lists before "+{n} más" (§7.2). */
export const PANEL_DIFF_MAX = 40;

export const SANDBOX_DESK_COPY = {
  inUse: { es: "El sandbox de este proyecto lo está usando otra ventana de freevibe.", en: "This project's sandbox is in use by another freevibe window." },
  entered: { es: "Ahora la IA trabaja en el sandbox · {n}", en: "The AI now works in the sandbox · {n}" },
  online: { es: "con internet", en: "with internet" },
  offline: { es: "sin internet", en: "without internet" },
  enterFailed: { es: "No se pudo entrar en el sandbox ({r}). La IA sigue en tu ordenador.", en: "Could not enter the sandbox ({r}). The AI stays on your computer." },
  left: { es: "Has vuelto a tu ordenador · modo {m}", en: "Back on your computer · {m} mode" },
  networkSet: { es: "Red del sandbox configurada: {n}.", en: "Sandbox network set: {n}." },
  applyCancelled: { es: "Revisión cancelada: empezó otra tarea. Vuelve a abrir «Revisar y aplicar» cuando termine.", en: "Review cancelled: another task started. Open «Review and apply» again when it ends." },
  resumeCancelled: { es: "No se ha entrado en el sandbox: empezó otra tarea en tu ordenador. Vuelve a elegir el sandbox cuando termine.", en: "The sandbox was not entered: another task started on your computer. Choose the sandbox again when it ends." },
  resumeLate: { es: "No se ha entrado en el sandbox: hay una tarea en marcha. Vuelve a elegirlo cuando termine.", en: "The sandbox was not entered: a task is running. Choose it again when it ends." },
} as const;

/** SC-18: what the plane's audit log records of a project's sandbox (on, off, network). */
export type SandboxAuditLine =
  | { readonly event: "sandbox.on"; readonly fields: { readonly network: SandboxNetwork; readonly requested: SandboxNetwork } }
  | { readonly event: "sandbox.off"; readonly fields: { readonly mode: PermissionMode } }
  | { readonly event: "sandbox.network"; readonly fields: { readonly network: SandboxNetwork } };

/** The mode names of the status line (the TUI's footer words), for the exit line. */
export const MODE_NAMES: Readonly<Record<PermissionMode, Localized>> = {
  ask: { es: "Preguntar", en: "Ask" },
  "auto-edit": { es: "Editar sin preguntar", en: "Edit without asking" },
  auto: { es: "Auto", en: "Auto" },
  full: { es: "Permisos completos", en: "Full permissions" },
  "accept-all": { es: "Aceptar todo", en: "Accept all" },
  plan: { es: "Solo planear", en: "Plan only" },
};

/** What the last enter ended in (kept until the next enter). */
export type LastEnter =
  | { readonly status: "entered"; readonly network: SandboxNetwork }
  | { readonly status: "failed"; readonly failure: SandboxFailure; readonly text: Localized }
  | { readonly status: "in-use"; readonly text: Localized }
  | { readonly status: "error"; readonly text: Localized }
  | { readonly status: "cancelled" };

export interface SandboxDeskState {
  readonly on: boolean;
  readonly network?: SandboxNetwork;
  /** The `sandbox-open` activity runs now. */
  readonly opening: boolean;
  /** A copy of this project exists on disk (a previous sandbox's work). */
  readonly existingCopy: boolean;
  readonly chatOnly: boolean;
  readonly last?: LastEnter;
  /** The open sandbox's isolation (its lease): tier and grade (§7.2 status). */
  readonly tier?: string;
  readonly grade?: string;
  /** The last command run with "Ejecutar en el sandbox", redacted (Repetir shows it). */
  readonly lastCommand?: string;
}

export type EnterStart =
  | { readonly status: "started" }
  | { readonly status: "already" }
  /** A previous copy exists: `confirm/sandbox-resume` is open and the enter waits for its answer. */
  | { readonly status: "awaiting-consent"; readonly promptId: string }
  | { readonly status: "refused"; readonly reason: "busy" | "chat-only" | "closed" };

/** A change of the copy with its §7.5 review group (J0: bloqueado, marcado, código, multimedia, borrado), for the panel's list. */
export type GroupedDiffEntry = SandboxDiffEntry & { readonly preview?: string; readonly group?: ApplyGroup };

export type DiffResult =
  | { readonly status: "ok"; readonly entries: readonly GroupedDiffEntry[]; readonly total: number }
  | { readonly status: "not-open" }
  | { readonly status: "sandbox-busy" };

export interface SandboxDeskDeps {
  readonly service: AgentService;
  readonly root: string;
  readonly chatOnly: boolean;
  /** The project's redactor (an error's message may name a secret). */
  readonly redact: (text: string) => string;
  /** Saves `app.sandboxNetwork` (only after the sandbox took the network). */
  readonly saveNetwork: (network: SandboxNetwork) => Promise<void>;
  /** Seams. */
  readonly existingCopy?: typeof existingSandboxCopy;
  readonly diff?: typeof diffSandboxWorkspace;
  readonly review?: typeof reviewSandboxChanges;
  /** "Ejecutar en el sandbox": the session, the shell and the model note (absent: exec is refused like chat-only). */
  readonly exec?: Omit<SandboxExecDeps, "service">;
  /** app.json `webShell`, read live (D22: a command from the browser). */
  readonly webShell?: () => Promise<boolean>;
  /** SC-18: each sandbox on, off and network change, for the plane's audit log. */
  readonly audit?: (line: SandboxAuditLine) => void;
}

export type ExecStart =
  /** Runs now, or once the sandbox it enters first is on; `command` is the one it runs (unredacted: the caller redacts). */
  | { readonly status: "started" | "entering"; readonly done: Promise<void>; readonly command: string }
  | { readonly status: "refused"; readonly reason: "busy" | "resume-pending" | "chat-only" | "closed" | "web-shell-off" | "no-command"; readonly command?: string };

export interface SandboxDesk {
  state(): Promise<SandboxDeskState>;
  /** Starts entering; `done` settles with the outcome (tests wait on it, the route does not). */
  enter(request: EnterRequest): Promise<EnterStart & { readonly done?: Promise<EnterOutcome> }>;
  /** §7.2 "Empezar de cero" (`confirm/sandbox-reset` when unapplied files would be lost). */
  reset(): Promise<ResetStart>;
  exit(): Promise<ExitOutcome>;
  setNetwork(network: SandboxNetwork): Promise<NetworkOutcome>;
  diff(): Promise<DiffResult>;
  apply(): Promise<ApplyReviewOutcome>;
  /** One listed file's diff on the open review card, by that card's index (P64). */
  applyDiff(promptId: string, index: number): Promise<ApplyFileDiff>;
  /** Runs `command` in the sandbox, entering first when it is off (P61). */
  exec(command: string): Promise<ExecStart>;
  /** Runs the last command again (P62). */
  rerun(): Promise<ExecStart>;
}

const networkName = (network: SandboxNetwork): Localized => (network === "online" ? SANDBOX_DESK_COPY.online : SANDBOX_DESK_COPY.offline);

export function createSandboxDesk(deps: SandboxDeskDeps): SandboxDesk {
  const { service } = deps;
  const sandbox = service.sandbox;
  let last: LastEnter | undefined;
  const info = (tone: "ok" | "warn" | "error", text: Localized): void => service.publish({ type: "info", tone, text });
  let lastCommand: string | undefined;

  // §7.5 step 1: a turn or a command that starts before the review's answer could change the copy under
  // it; the card is cancelled (the answer would write nothing anyway) and every client is told why.
  // The resume question (§7.1) is cancelled the same way (S9B-R1-04): the turn already runs on the host, so a
  // later "Seguir con la copia" could not enter anyway, and the user is told instead of nothing happening.
  service.subscribe((frame) => {
    const e = frame.e;
    if (e.type !== "activity" || e.state !== "start" || (e.kind !== "turn" && e.kind !== "shell")) return;
    // Only work on the host can make the resume question stale (S9B-R2-01): the card asks about entering.
    const onHost = sandbox.current() === undefined;
    const cancelAll = (kind: string, text: Localized): void => {
      const open = service.pending().filter((prompt) => prompt.kind === kind);
      for (const prompt of open) service.cancelPrompt(prompt.id);
      if (open.length > 0) info("warn", text);
    };
    cancelAll("confirm/sandbox-apply", SANDBOX_DESK_COPY.applyCancelled);
    if (onHost) cancelAll("confirm/sandbox-resume", SANDBOX_DESK_COPY.resumeCancelled);
  }, service.stream().lastSeq);

  /** The outcome as every client sees it, and as `state()` keeps it. */
  const settle = (outcome: EnterOutcome): void => {
    switch (outcome.status) {
      case "entered": {
        last = { status: "entered", network: outcome.network };
        deps.audit?.({ event: "sandbox.on", fields: { network: outcome.network, requested: outcome.requested } });
        info("ok", fill(SANDBOX_DESK_COPY.entered, { n: networkName(outcome.network) }));
        // Online asked, none granted: the sandbox stays offline and says why (fail closed, §7.4).
        if (outcome.requested === "online" && outcome.network !== "online") info("warn", SANDBOX_COPY.offline);
        return;
      }
      case "failed": {
        const text = sandboxFailureText(outcome.failure);
        last = { status: "failed", failure: outcome.failure, text };
        info("error", text);
        return;
      }
      case "in-use":
        last = { status: "in-use", text: SANDBOX_DESK_COPY.inUse };
        info("error", SANDBOX_DESK_COPY.inUse);
        return;
      case "cancelled":
        last = { status: "cancelled" };
        return;
      default:
        return;
    }
  };

  const refusal = (): Exclude<EnterStart, { readonly status: "started" | "awaiting-consent" }> | undefined => {
    if (deps.chatOnly) return { status: "refused", reason: "chat-only" };
    if (sandbox.current() !== undefined) return { status: "already" };
    if (service.activity() !== undefined) return { status: "refused", reason: "busy" };
    return undefined;
  };

  const start = (request: EnterRequest): Promise<EnterOutcome> =>
    sandbox.enter(request).then((outcome) => {
      settle(outcome);
      return outcome;
    }, (error: unknown) => {
      // The session could not be reopened inside the sandbox: it stays on the host, and every client is told.
      const text = fill(SANDBOX_DESK_COPY.enterFailed, { r: deps.redact(error instanceof Error ? error.message : String(error)) });
      last = { status: "error", text };
      info("error", text);
      return { status: "cancelled" } as const;
    });

  /** P61: refused like `!` (chat-only, webShell off) or while something runs; enters first when off. */
  const execute = async (command: string): Promise<ExecStart> => {
    const exec = deps.exec;
    if (deps.chatOnly || exec === undefined) return { status: "refused", reason: "chat-only", command };
    if (!(await (deps.webShell ?? (async () => true))())) return { status: "refused", reason: "web-shell-off", command };
    if (service.activity() !== undefined || service.queued().length > 0) return { status: "refused", reason: "busy", command };
    // The resume question decides how the sandbox is entered (keep the copy or start over, and its network):
    // a command does not enter around it (S9B-R2-01).
    if (service.pending().some((prompt) => prompt.kind === "confirm/sandbox-resume")) return { status: "refused", reason: "resume-pending", command };
    lastCommand = command;
    const run = (): Promise<void> => runInSandbox(command, { ...exec, service });
    const refused = refusal();
    if (refused?.status === "already") return { status: "started", done: run(), command };
    if (refused !== undefined) return { ...refused, command };
    // Entering for a command keeps a previous copy (nothing is lost); "Empezar de cero" is the panel's own.
    const done = start({ fresh: false }).then((outcome) => (outcome.status === "entered" ? run() : undefined));
    return { status: "entering", done, command };
  };

  return {
    async state() {
      const network = sandbox.network();
      const copy = deps.chatOnly ? undefined : await (deps.existingCopy ?? existingSandboxCopy)(deps.root).catch(() => undefined);
      const lease = sandbox.current()?.executor.lease;
      return {
        on: network !== undefined,
        ...(network !== undefined ? { network } : {}),
        ...(network !== undefined ? { tier: lease?.tier ?? "unknown", grade: lease?.grade ?? "attended" } : {}),
        ...(lastCommand !== undefined ? { lastCommand: deps.redact(lastCommand) } : {}),
        opening: service.activity() === "sandbox-open",
        existingCopy: copy !== undefined,
        chatOnly: deps.chatOnly,
        ...(last !== undefined ? { last } : {}),
      };
    },

    async enter(request) {
      const refused = refusal();
      if (refused !== undefined) return refused;
      // §7.1: with no explicit choice, a previous copy is a question first (keep it, or start from scratch).
      if (request.fresh !== undefined) return { status: "started", done: start(request) };
      const question = await sandbox.askResume();
      if (question.status === "refused") return { status: "refused", reason: question.reason };
      if (question.status === "none") {
        const late = refusal();
        return late ?? { status: "started", done: start(request) };
      }
      const done = question.done.then((choice): Promise<EnterOutcome> | EnterOutcome => {
        if (choice === undefined) return { status: "cancelled" };
        if (refusal() === undefined) return start({ ...request, fresh: choice.fresh });
        // An answer that can no longer enter says so (S9B-R1-04), instead of closing the card with nothing.
        info("warn", SANDBOX_DESK_COPY.resumeLate);
        return { status: "refused", reason: "busy" };
      });
      return { status: "awaiting-consent", promptId: question.promptId, done };
    },

    async exit() {
      const left = await sandbox.exit();
      if (left.status === "left") {
        deps.audit?.({ event: "sandbox.off", fields: { mode: left.mode } });
        info("ok", fill(SANDBOX_DESK_COPY.left, { m: MODE_NAMES[left.mode] }));
      }
      return left;
    },

    async setNetwork(network) {
      const changed = await sandbox.setNetwork(network);
      if (changed.status !== "applied") return changed;
      await deps.saveNetwork(changed.network);
      deps.audit?.({ event: "sandbox.network", fields: { network: changed.network } });
      // The TUI's confirmation, to every client once the change is applied and saved (S9a-R2-06).
      info("ok", fill(SANDBOX_DESK_COPY.networkSet, { n: networkName(changed.network) }));
      return changed;
    },

    async diff() {
      const copy = sandbox.current()?.executor;
      if (copy === undefined) return { status: "not-open" };
      const held = await copy.whileQuiescent(async () => {
        const entries = await (deps.diff ?? diffSandboxWorkspace)(deps.root, copy.root);
        // The review's group of each listed change; a review that fails leaves the list without groups.
        const shown = entries.slice(0, PANEL_DIFF_MAX);
        const reviewed = await (deps.review ?? reviewSandboxChanges)(deps.root, copy.root, { only: new Set(shown.map((entry) => entry.path)) }).catch(() => []);
        const groups = new Map(reviewed.map((entry) => [entry.path, entry.group] as const));
        // Only reviewed raster changes, while the copy is quiescent. Never accept a browser-supplied path.
        const previews = new Map<string, string>();
        let remaining = 1_500_000;
        for (const entry of shown) {
          if (previews.size >= 3 || remaining <= 0) break;
          if (groups.get(entry.path) !== "media" || !/\.(png|jpe?g|webp)$/iu.test(entry.path)) continue;
          const bytes = await readTreeFileNoFollow(copy.root, entry.path, { maxBytes: remaining }).catch(() => undefined);
          if (!bytes) continue;
          const mime = bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a" ? "png"
            : bytes.subarray(0, 3).toString("hex") === "ffd8ff" ? "jpeg"
            : bytes.subarray(0, 4).toString() === "RIFF" && bytes.subarray(8, 12).toString() === "WEBP" ? "webp" : undefined;
          if (mime === undefined) continue;
          remaining -= bytes.length;
          previews.set(entry.path, "data:image/" + mime + ";base64," + bytes.toString("base64"));
        }
        return { total: entries.length, entries: shown.map((entry): GroupedDiffEntry => {
          const group = groups.get(entry.path) ?? (entry.kind === "deleted" ? "deleted" : undefined);
          const preview = previews.get(entry.path);
          return group === undefined ? entry : { ...entry, group, ...(preview ? { preview } : {}) };
        }) };
      });
      if (!held.ok) return { status: "sandbox-busy" };
      return { status: "ok", entries: held.value.entries, total: held.value.total };
    },

    apply: () => sandbox.review(),

    async applyDiff(promptId, index) {
      const entry = reviewEntryOf(service.pending(), promptId, index);
      if (entry === undefined) return { status: "not-found" };
      const copy = sandbox.current()?.executor;
      if (copy === undefined) return { status: "sandbox-busy" };
      return applyFileDiff(deps.root, copy, entry);
    },

    exec: (command) => execute(command),

    rerun: () => (lastCommand === undefined ? Promise.resolve({ status: "refused", reason: "no-command" }) : execute(lastCommand)),

    reset: () => sandbox.reset(),
  };
}
