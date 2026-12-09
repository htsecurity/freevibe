/**
 * The session tools both clients reach through the service (web spec §1.4, S6 amendment of S3): compact,
 * changes and diffs, undo, the last command output, command grants, thoughts, stats, security, loops,
 * the `@` completion, the input history and the welcome facts. The client's session pieces (the undo
 * journal, the grant store, compaction, the stats tracker, the input history file…) are the port; the
 * rules are here:
 *  - nothing that rewrites the session or the project runs while another activity runs (refused `busy`);
 *  - undo is host-only, asks `confirm/undo` and then `confirm/undo-overwrite` when files changed after the
 *    turn (a TUI caller drew both itself and calls applyUndo), is bound to the turn it showed (a turn
 *    starting meanwhile cancels the consent), runs as the one `undo` activity and notes the ChangeTracker
 *    before its first write (F2, project-writes.ts);
 *  - every text read back (output, thoughts, grants) is stripped of terminal sequences and redacted.
 */
import { stripTerminal } from "../../lib/sanitize.js";
import type { SessionStatsSnapshot } from "../stats.js";
import type { UndoJournal, UndoOutcome, UndoPlan } from "../undo.js";
import type { ActionResult } from "./action-result.js";
import { undoCard, undoOverwriteCard } from "./cards-confirm.js";
import { undoNoted, type WriteTracker } from "./project-writes.js";
import type { OpenPrompt, PromptResolution, PromptScope } from "./prompt-broker.js";
import type { ActivityKind } from "./service-event.js";
import type { ChangedFile, SessionRecord } from "./session-record.js";
import { thoughtAt } from "./thought-log.js";
import type { Thought } from "./thought-log.js";

/** `/init` (P15): the turn the TUI starts, in the words the model reads (English, like every system text). */
export const INIT_PROMPT = "Create or update AGENTS.md at the root of this project. Inspect this project and describe its build, test commands, and repository conventions. Ask before changing files when the mode requires it.";

/** The loop detector's kinds (`/loops`, P34): always on. */
export const LOOP_DETECTORS = ["exact-repeat", "oscillation", "error-thrash", "no-progress", "text-repeat"] as const;

/** The binding action of the undo consents (a turn starting retargets it away). */
export const UNDO_ACTION = "undo";

/** `/seguridad` (P67): where the agent runs. */
export type SecurityModel =
  | { readonly kind: "host" }
  | { readonly kind: "sandbox"; readonly tier: string; readonly grade: string; readonly network: "none" | "bridge" };

export interface LoopsStatus {
  readonly detectors: readonly string[];
  readonly autoAdvisor: boolean;
  readonly advisorModel?: string;
}

/** The `@` completion as the shared code returns it (app/slash.ts completeFile's shape, without its labels). */
export interface FileCompletion {
  readonly start: number;
  readonly end: number;
  readonly candidates: readonly { readonly insert: string; readonly protected?: boolean }[];
}

export interface ContextFacts {
  readonly usedTokens: number;
  readonly window?: number;
  readonly percent?: number;
  /** There is a conversation to compact and nothing else runs. */
  readonly compactable: boolean;
}

export type CompactOutcome =
  | { readonly status: "compacted"; readonly beforeTokens: number; readonly afterTokens: number }
  | { readonly status: "failed" }
  | { readonly status: "refused"; readonly code: "busy" | "closed" | "no-session" };

export type UndoPlanView =
  | { readonly status: "plan"; readonly plan: UndoPlan }
  | { readonly status: "unavailable"; readonly reason: "sandbox" | "none" | "chat-only" };

export interface ThoughtView {
  readonly index: number;
  readonly total: number;
  readonly text: string;
  readonly chars: number;
  readonly ms: number;
}

/** The client's session pieces the tools read and change. Every member is optional: a missing one answers "nothing". */
export interface SessionToolsPort {
  readonly chatOnly: boolean;
  /** Where commands run now. */
  executor(): "host" | "sandbox";
  /** The open session's undo journal (host sessions only). */
  journal?(): Pick<UndoJournal, "plan" | "undo"> | undefined;
  /** The open session's command grants ("Sí para <comando> durante esta sesión"). */
  grants?(): { list(): readonly string[]; revoke(command: string): void } | undefined;
  /** Compacts the open session's history; false when it could not. */
  compact?(signal: AbortSignal): Promise<boolean>;
  /** The open session's history estimate in tokens. */
  historyTokens?(): number;
  /** The session model's context window, when known. */
  contextWindow?(): number | undefined;
  stats?(): SessionStatsSnapshot;
  security?(): SecurityModel;
  loops?(): Omit<LoopsStatus, "detectors">;
  completeFile?(text: string, cursor: number): FileCompletion | undefined;
  inputHistory?(): Promise<readonly string[]>;
  /** The client keeps its own thoughts (the TUI's printer); by default the service's record does. */
  thoughts?(): readonly Thought[];
  /** The client's wrapper around the one activity (the TUI's Esc and ticker); by default the service's. */
  runActivity?<T>(kind: ActivityKind, work: (signal: AbortSignal) => Promise<T>): Promise<T>;
}

export interface SessionToolsDeps {
  readonly port: SessionToolsPort | undefined;
  readonly record: SessionRecord;
  readonly changes: WriteTracker;
  readonly scope: PromptScope;
  /** The running activity, or "input" while another client's input owns the slot (S6-R1-03). */
  readonly activity: () => ActivityKind | "input" | undefined;
  readonly runActivity: <T>(kind: ActivityKind, work: (signal: AbortSignal) => Promise<T>) => Promise<T>;
  readonly open: (request: OpenPrompt) => { readonly id: string; readonly resolution: Promise<PromptResolution> };
  readonly redact: (text: string) => string;
  readonly closed: () => boolean;
  /** The outcome of an undo another client confirmed (`info`), and its failure. */
  readonly undone: (outcome: UndoOutcome) => void;
  readonly failed: (error: unknown) => void;
  /** A confirmed undo that did not run: another activity held the slot, or the turn is no longer the newest (polish F1). */
  readonly notUndone: (reason: "busy" | "stale") => void;
}

export interface SessionTools {
  /** `/compactar` (P19): abortable, as the one `compact` activity. */
  compact(): Promise<CompactOutcome>;
  /** `/contexto` (P20). */
  context(): ContextFacts;
  /** `/diff` (P21): this session's changed files, with opaque indexes. */
  changedFiles(): readonly ChangedFile[];
  /** A changed file's last diff by an index changes() issued; undefined for any other index. */
  diffAt(index: number): ReturnType<SessionRecord["diffAt"]>;
  diff(path: string): ReturnType<SessionRecord["diffOf"]>;
  /** `/salida` (P23): the last command's full output, stripped and redacted. */
  output(): string | undefined;
  /** A `!` run's output (the shell runner already redacted it). */
  noteOutput(text: string): void;
  /** `/deshacer` (P22): what undoing the newest turn would do. */
  undoPlan(): Promise<UndoPlanView>;
  /** A remote client's undo: `confirm/undo`, then `confirm/undo-overwrite` when needed, then the undo. */
  undo(turnId: string): Promise<ActionResult>;
  /** The undo itself, once the user confirmed (the TUI drew its own dialogs). */
  applyUndo(turnId: string, overwriteChanged: boolean): Promise<UndoOutcome>;
  /** `/permisos` (P47): the session's command grants, redacted. */
  grants(): readonly string[];
  /** Revokes the grant shown (redacted) as `command`; false when none matches. */
  revokeGrant(command: string): boolean;
  /** `/pensamiento n` and Alt+T (P09): the n-th thought from the end, redacted. */
  thoughts(n?: number): ThoughtView | undefined;
  stats(): SessionStatsSnapshot | undefined;
  security(): SecurityModel;
  loops(): LoopsStatus;
  completeFile(text: string, cursor: number): FileCompletion | undefined;
  /** The composer's ↑ history (P10), redacted when it was recorded. */
  inputHistory(): Promise<readonly string[]>;
}

const tokensOf = (port: SessionToolsPort | undefined): number => port?.historyTokens?.() ?? 0;

export function createSessionTools(deps: SessionToolsDeps): SessionTools {
  const { port, record } = deps;
  const clean = (text: string): string => deps.redact(stripTerminal(text));
  const busy = (): boolean => deps.activity() !== undefined;
  const host = (): boolean => port !== undefined && !port.chatOnly && port.executor() === "host";
  const run = <T>(kind: ActivityKind, work: (signal: AbortSignal) => Promise<T>): Promise<T> =>
    port?.runActivity !== undefined ? port.runActivity(kind, work) : deps.runActivity(kind, work);

  const applyUndo = async (turnId: string, overwriteChanged: boolean): Promise<UndoOutcome> => {
    const journal = port?.journal?.();
    if (journal === undefined || !host()) return { restored: [], skipped: [] };
    const outcome = await run("undo", () => undoNoted({ journal, planId: turnId, overwriteChanged, changes: deps.changes }));
    record.forget(outcome.restored);
    return outcome;
  };

  /** The confirmed, still current plan for `turnId`, or undefined. */
  const currentPlan = async (turnId: string): Promise<UndoPlan | undefined> => {
    const plan = await port?.journal?.()?.plan();
    return plan !== undefined && plan.id === turnId ? plan : undefined;
  };

  const confirmed = (resolution: PromptResolution, turnId: string): boolean =>
    resolution.by === "client" && resolution.value === "yes" && resolution.binding?.action === UNDO_ACTION && resolution.binding.target === turnId;

  const askOverwrite = async (plan: UndoPlan): Promise<boolean | undefined> => {
    if (!plan.files.some((file) => file.state === "changed")) return false;
    const opened = deps.open({
      kind: "confirm/undo-overwrite", scope: deps.scope, lifetime: "ui", card: undoOverwriteCard(),
      detail: { undo: { turnId: plan.id, files: plan.files.filter((file) => file.state === "changed").map((file) => ({ ...file, rel: clean(file.rel) })) } },
      binding: { action: UNDO_ACTION, target: plan.id },
    });
    const answer = await opened.resolution;
    // As the TUI: "no" (or Esc) undoes the rest and keeps the files that changed again; a turn starting cancels it all.
    if (answer.by !== "client") return undefined;
    return confirmed(answer, plan.id);
  };

  /** The user said yes, so a confirmed undo that cannot run says why instead of closing in silence (polish F1). */
  const runConfirmed = async (turnId: string): Promise<void> => {
    if (deps.closed()) return;
    if (busy()) return deps.notUndone("busy");
    const plan = await currentPlan(turnId);
    if (plan === undefined) return deps.notUndone("stale");
    const overwrite = await askOverwrite(plan);
    if (overwrite === undefined || deps.closed()) return;
    if (busy()) return deps.notUndone("busy");
    if ((await currentPlan(turnId)) === undefined) return deps.notUndone("stale");
    deps.undone(await applyUndo(turnId, overwrite));
  };

  return {
    async compact() {
      if (deps.closed()) return { status: "refused", code: "closed" };
      if (port?.compact === undefined) return { status: "refused", code: "no-session" };
      if (busy()) return { status: "refused", code: "busy" };
      const compact = port.compact.bind(port);
      const beforeTokens = tokensOf(port);
      const ok = await run("compact", (signal) => compact(signal));
      return ok ? { status: "compacted", beforeTokens, afterTokens: tokensOf(port) } : { status: "failed" };
    },
    context() {
      const usedTokens = tokensOf(port);
      const window = port?.contextWindow?.();
      const percent = window !== undefined && window > 0 ? Math.min(100, Math.round((usedTokens / window) * 100)) : undefined;
      return { usedTokens, ...(window !== undefined ? { window } : {}), ...(percent !== undefined ? { percent } : {}), compactable: usedTokens > 0 && !busy() && port?.compact !== undefined };
    },
    changedFiles: () => record.changes().map((file) => ({ ...file, path: clean(file.path) })),
    diffAt: (index) => record.diffAt(index),
    diff: (path) => record.diffOf(path),
    output() {
      const text = record.output();
      return text === undefined ? undefined : clean(text);
    },
    noteOutput: (text) => record.noteOutput(text),
    async undoPlan() {
      if (port === undefined || port.chatOnly) return { status: "unavailable", reason: "chat-only" };
      if (port.executor() === "sandbox") return { status: "unavailable", reason: "sandbox" };
      const plan = await port.journal?.()?.plan();
      return plan === undefined ? { status: "unavailable", reason: "none" } : { status: "plan", plan };
    },
    async undo(turnId) {
      if (deps.closed()) return { status: "refused", code: "closed" };
      if (!host()) return { status: "refused", code: "unavailable" };
      if (busy()) return { status: "refused", code: "busy" };
      const plan = await currentPlan(turnId);
      if (plan === undefined) return { status: "refused", code: "stale" };
      const opened = deps.open({
        kind: "confirm/undo", scope: deps.scope, lifetime: "ui", card: undoCard(),
        detail: { undo: { turnId, files: plan.files.map((file) => ({ ...file, rel: clean(file.rel) })) } },
        binding: { action: UNDO_ACTION, target: turnId },
      });
      void opened.resolution.then((resolution) => (confirmed(resolution, turnId) ? runConfirmed(turnId) : undefined)).catch((error: unknown) => deps.failed(error));
      return { status: "awaiting-consent", promptId: opened.id };
    },
    applyUndo,
    grants: () => (port?.grants?.()?.list() ?? []).map(clean),
    revokeGrant(command) {
      const grants = port?.grants?.();
      const raw = grants?.list().find((item) => item === command || clean(item) === command);
      if (grants === undefined || raw === undefined) return false;
      grants.revoke(raw);
      return true;
    },
    thoughts(n = 1) {
      const found = thoughtAt(port?.thoughts?.() ?? record.thoughts(), n);
      return found === undefined ? undefined : { index: found.index, total: found.total, text: clean(found.thought.text), chars: found.thought.chars, ms: found.thought.ms };
    },
    stats: () => port?.stats?.(),
    security: () => port?.security?.() ?? { kind: "host" },
    loops: () => ({ detectors: LOOP_DETECTORS, autoAdvisor: false, ...(port?.loops?.() ?? {}) }),
    completeFile: (text, cursor) => (port === undefined || port.chatOnly ? undefined : port.completeFile?.(text, cursor)),
    inputHistory: async () => (port?.inputHistory === undefined ? [] : [...(await port.inputHistory())].map(clean)),
  };
}
