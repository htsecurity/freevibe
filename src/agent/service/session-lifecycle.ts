import { historyMayHaveChanged, type ChangeTracker } from "../permissions/changes.js";
import type { LoadedSession, SessionStore, SessionWriter } from "../session-store.js";
import type { HistoryEntry } from "../types.js";
import type { Activity } from "./activity.js";
import { previousSession } from "./handoff.js";
import type { InputSlot } from "./input-queue.js";
import type { ActionResult } from "./mode-control.js";
import type { ServiceEvent } from "./service-event.js";

/**
 * The session lifecycle the service owns (web spec §1.4 newSession, resume, continueLatest,
 * requestRestart, start; ChangeTracker [WT]): "Yes for this session, I understand the risk" and the session's
 * approved web hosts end with the session (a new or resumed one, not a reopen that keeps grants); a
 * resumed session whose AI wrote marks the tracker; one tracker for the service's whole life. Building
 * the AgentSession (executor, models, tools) is the client's SessionPort.open today; the rules around
 * it are here, so every open goes through them.
 */

export interface SessionPort {
  readonly root: string;
  readonly chatOnly: boolean;
  /** Builds and installs the session (AppController's open today). */
  open(history: readonly HistoryEntry[], writer: SessionWriter | undefined, preserveGrants: boolean): Promise<void>;
  /** The open session's id and history, if one is open. */
  current(): { readonly id: string | undefined; readonly history: readonly HistoryEntry[] } | undefined;
  /** The session store (rebuilt when the gateway restarts). */
  store(): Pick<SessionStore, "resume" | "list">;
  /** Restarts the gateway and reopens the session keeping grants (the client owns the gateway today). */
  restart(): Promise<void>;
  /** Starts the sandbox and opens the session in it; false when it could not (the client owns the sandbox today). */
  enterSandbox?(): Promise<boolean>;
}

export interface StartOptions {
  readonly enterSandbox?: boolean;
  readonly continueLast?: boolean;
  /** False: the client announces the mode itself after drawing its welcome (the TUI). */
  readonly announce?: boolean;
}

export interface StartOutcome {
  /** Whether the sandbox started, when it was asked for. */
  readonly sandbox: boolean | undefined;
  readonly resumed: ResumeOutcome;
}

export type ResumeOutcome =
  | { readonly status: "resumed"; readonly id: string; readonly session: LoadedSession }
  | { readonly status: "refused"; readonly code: "chat-only" | "other-process" | "not-found" | "unreadable" | "invalid-id" | "other-project" | "closed" | "busy" }
  | { readonly status: "none" };

export type RestartReason = "settings" | "providers" | "local" | "shell";

/** A gateway restart failed: restarted() rejects with it; the clients were already told (an `info` error). */
export class RestartFailedError extends Error {
  constructor(cause: unknown) {
    super("The gateway restart failed.", { cause });
    this.name = "RestartFailedError";
  }
}

/** How a restart ended: restarted() turns a failure into RestartFailedError. */
type RestartOutcome = { readonly ok: true } | { readonly ok: false; readonly error: RestartFailedError };

const RESTART_OK: RestartOutcome = { ok: true };

export interface SessionLifecycleDeps {
  readonly port: SessionPort;
  readonly changes: ChangeTracker;
  readonly activity: Activity;
  /** The session's approved web hosts end with it. */
  readonly forgetSessionGrants: () => void;
  readonly emit: (event: Extract<ServiceEvent, { readonly type: "session-opened" }>) => void;
  /** The mode's startup notice (mode-control.ts announce). */
  readonly announce: () => void;
  /**
   * Who holds the input slot, seen from the caller (input-queue.ts slot()). "other": a restart asked for now
   * waits until that input is done; "own"/"own-aborted": the running input asked for it itself. "free" (no
   * input runs) reads the same from any async context.
   */
  readonly inputSlot?: () => InputSlot;
  /** A restart failed: the clients are told (never an unhandled rejection). */
  readonly failed?: (error: unknown) => void;
}

export interface SessionLifecycle {
  openSession(history: readonly HistoryEntry[], writer: SessionWriter | undefined, preserveGrants: boolean): Promise<void>;
  newSession(): Promise<ActionResult>;
  resume(id: string): Promise<ResumeOutcome>;
  continueLatest(): Promise<ResumeOutcome>;
  requestRestart(reason: RestartReason): "now" | "after-turn";
  /** Resolves when the restart asked for (now or after the turn) has finished; rejects with RestartFailedError when it (the last one) failed. */
  restarted(): Promise<void>;
  /**
   * An activity ended, or an input released the slot: a restart asked for meanwhile runs now, except another
   * client's while an input still runs (S3-C1-01): that one waits until the input releases the slot.
   */
  activityEnded(): void;
  /** Startup: the sandbox if asked, a session if none is open, the latest one if asked, then the mode notice. */
  start(options: StartOptions): Promise<StartOutcome>;
  /** Service close: a restart still pending never runs; restarted() waiters resolve. */
  close(): void;
}

/** A restart asked for while busy: its waiters get the outcome once it has run. */
interface PendingRestart {
  readonly done: Promise<RestartOutcome>;
  readonly release: (outcome: RestartOutcome) => void;
  /** The running input asked for it itself (it awaits restarted()): it runs when the input's activity ends. */
  readonly byInput: boolean;
}

export function createSessionLifecycle(deps: SessionLifecycleDeps): SessionLifecycle {
  const { port, changes } = deps;
  const inputSlot = (): InputSlot => deps.inputSlot?.() ?? "free";
  let pending: PendingRestart | undefined;
  /** The restart running now; it never rejects (a failure is its outcome). */
  let restarting: Promise<RestartOutcome> | undefined;
  /** How the last restart ended, kept until the next one starts: restarted() asked for after it ended still reports it. */
  let last: RestartOutcome = RESTART_OK;
  /** The service closed: a resume still running gives back the writer it took (S6-R3-03). */
  let closed = false;

  const openSession = async (history: readonly HistoryEntry[], writer: SessionWriter | undefined, preserveGrants: boolean): Promise<void> => {
    if (!preserveGrants) {
      changes.forgetRisk();
      deps.forgetSessionGrants();
    }
    await port.open(history, writer, preserveGrants);
    if (!preserveGrants) deps.emit({ type: "session-opened", id: port.current()?.id ?? "", resumed: writer !== undefined });
  };

  const resume = async (id: string): Promise<ResumeOutcome> => {
    if (port.chatOnly) return { status: "refused", code: "chat-only" };
    const resumed = await port.store().resume(id, { projectRoot: port.root, markLedgerStale: () => { /* the open creates a fresh ledger */ } });
    if (!resumed.ok) return { status: "refused", code: resumed.reason };
    // Closed while the conversation was read or opened: nothing may keep its lock (S6-R3-03).
    const closedNow = async (): Promise<ResumeOutcome | undefined> => {
      if (!closed) return undefined;
      await resumed.writer.release().catch(() => undefined);
      return { status: "refused", code: "closed" };
    };
    const before = await closedNow();
    if (before !== undefined) return before;
    // A resumed session whose AI wrote files: those files are on disk, so Auto asks before running them.
    if (historyMayHaveChanged(resumed.session.entries)) changes.note();
    await openSession(resumed.session.entries, resumed.writer, false);
    return (await closedNow()) ?? { status: "resumed", id: resumed.session.id, session: resumed.session };
  };

  const startRestart = (): Promise<RestartOutcome> => {
    last = RESTART_OK;
    // A failure is caught here (S3-R3-02): reported to the clients and kept as the outcome restarted() reads.
    const outcome = deps.activity.run("restart", () => port.restart()).then(
      (): RestartOutcome => RESTART_OK,
      (error: unknown): RestartOutcome => {
        deps.failed?.(error);
        return { ok: false, error: new RestartFailedError(error) };
      },
    );
    // Cleared by identity: a restart chained from activityEnded must not be wiped by the previous one's finally.
    const mine: Promise<RestartOutcome> = outcome.then((ended) => {
      if (restarting === mine) {
        restarting = undefined;
        last = ended;
      }
      return ended;
    });
    restarting = mine;
    return mine;
  };

  const continueLatest = async (): Promise<ResumeOutcome> => {
    if (port.chatOnly) return { status: "none" };
    const previous = previousSession(await port.store().list(port.root), port.current()?.id);
    return previous ? resume(previous.id) : { status: "none" };
  };

  const start = async (options: StartOptions): Promise<StartOutcome> => {
    const sandbox = options.enterSandbox === true && port.enterSandbox ? await port.enterSandbox() : undefined;
    if (port.current() === undefined) await openSession([], undefined, false);
    const resumed: ResumeOutcome = options.continueLast === true ? await continueLatest() : { status: "none" };
    if (options.announce !== false) deps.announce();
    return { sandbox, resumed };
  };

  return {
    openSession,
    start,
    async newSession() {
      await openSession([], undefined, false);
      return { status: "applied" };
    },
    resume,
    continueLatest,
    requestRestart() {
      const slot = inputSlot();
      // S3-C1-02: not gated on `restarting`. It outlives the restart's activity only until its outcome is recorded; a
      // restart asked for in that gap (an input the activity's end started, a retry from the failure's info) runs now.
      if (deps.activity.current() === undefined && slot !== "other") {
        const started = startRestart();
        // A restart another client asked for while this input held the slot: this one starts after it was asked, so it serves both.
        if (pending !== undefined) {
          const { release } = pending;
          pending = undefined;
          void started.then(release);
        }
        return "now";
      }
      const byInput = slot === "own" || slot === "own-aborted";
      if (pending === undefined) {
        let release: (outcome: RestartOutcome) => void = () => undefined;
        const done = new Promise<RestartOutcome>((resolve) => { release = resolve; });
        pending = { done, release, byInput };
      } else if (byInput && !pending.byInput) {
        pending = { ...pending, byInput };
      }
      return "after-turn";
    },
    async restarted() {
      // S3-C1-01: the running input never waits on a restart another client asked for, which waits for that input's release.
      const slot = inputSlot();
      const ownInput = slot === "own" || slot === "own-aborted";
      const waiting = pending !== undefined && (pending.byInput || !ownInput) ? pending.done : undefined;
      const outcome = await (waiting ?? restarting ?? last);
      if (!outcome.ok) throw outcome.error;
    },
    close() {
      closed = true;
      pending?.release(RESTART_OK);
      pending = undefined;
    },
    activityEnded() {
      if (pending === undefined || deps.activity.current() !== undefined) return;
      // S3-C1-01: the hook runs in the input's own async context, so "an input runs" is read context-free (not "other").
      if (!pending.byInput && inputSlot() !== "free") return;
      const { release } = pending;
      pending = undefined;
      void startRestart().then(release);
    },
  };
}
