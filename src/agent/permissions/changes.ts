/**
 * Whether the AI has written anything since the user last approved running the project's code: a file
 * tool wrote (or tried to), or a command ran that is neither on the read-only auto-run list nor a plain
 * project task. Auto mode on the host runs `npm test`, `pytest`, `make`… without a prompt only while
 * this is clean: a test file or a package.json script is ordinary code the model can rewrite, so after
 * a write running it is running whatever the model wrote (policy.ts autoRuns). A project task the user
 * approved on the host (its prompt answered, or Full; not a stored grant) makes it clean again; "Yes for this session, I
 * understand the risk" on the dirty card keeps it clean for the rest of the session (a new or resumed
 * session asks again, like the grants). Owned by the app for the whole run; shared with subtask children.
 *
 * Other processes (web spec §1.4 "Other processes' writes", F4): with `shared` (lib/write-epoch.ts,
 * injected so this stays pure), every note also bumps the root's cross-process write epoch, and
 * `refresh()` looks at it and at the other agents' presence markers. The project is then also dirty when
 * another agent advanced a related root's epoch since the last approval or acceptance (even after "I
 * understand the risk": that answer covered this session's AI only), or while another agent works on a
 * related root right now. The callers stay synchronous: `refresh()` updates what `changed()` reads, and
 * run-command awaits it before a project task Auto would run. A look that fails counts as a foreign write.
 */
import type { EpochSnapshot } from "../../lib/write-epoch.js";
import type { HistoryEntry } from "../types.js";

/** Which kind of freevibe agent another marker belongs to (lib/project-presence.ts PresenceClient). */
export type OtherAgentClient = "tui" | "headless" | "web";

/** Another live agent on a related root: the dirty card names it and offers no session option (F4). */
export interface OtherAgent {
  readonly client: OtherAgentClient;
  readonly since: number;
}

/** What a park keeps and an unpark restores (web spec §1.7): the epochs are those of the last approval. */
export interface ChangeTrackerState {
  readonly written: boolean;
  readonly riskAccepted: boolean;
  readonly epochs: Readonly<Record<string, number>>;
}

/** The part of lib/write-epoch.ts SharedWrites the tracker uses. */
export interface SharedWritesView {
  bump(): Promise<void>;
  snapshot(): Promise<EpochSnapshot>;
  observe(base: EpochSnapshot): Promise<{ readonly advanced: boolean; readonly snapshot: EpochSnapshot }>;
  otherAgents(): Promise<readonly OtherAgent[]>;
}

export interface ChangeTrackerOptions {
  /** Restored after a park; its epochs become the base the next look compares against. */
  readonly initial?: ChangeTrackerState;
  readonly shared?: SharedWritesView;
}

export interface ChangeTracker {
  /** Auto on the host must ask before a project task: something was written and the risk is not accepted. */
  changed(): boolean;
  /** The AI wrote a file or ran a command that may have changed the project. */
  note(): void;
  /** The user approved running the project's code as it is now (a project task they allowed ran on the host). */
  approved(): void;
  /** "Yes for this session, I understand the risk": dirty project tasks run unasked again. */
  acceptRisk(): void;
  /** A new or resumed session (/nuevo, /reanudar): the risk is asked again; what was written stays written. */
  forgetRisk(): void;
  /** How many notes so far (a queued `!` compares it, F15). Never reset. */
  writes(): number;
  /** What a park keeps. */
  state(): ChangeTrackerState;
  /** Looks at other agents' writes and markers (no-op without `shared`); `changed()` reads the result. */
  refresh(): Promise<void>;
  /** Another live agent on a related root, as of the last refresh. */
  otherAgent(): OtherAgent | undefined;
  /** Every bump started so far has been written (so a write that follows is counted by other agents first). */
  settled(): Promise<void>;
  /** True when this tracker sees other processes (it has `shared`). */
  readonly crossProcess: boolean;
}

interface CrossState {
  base: EpochSnapshot;
  seen: EpochSnapshot;
  foreign: boolean;
  other: OtherAgent | undefined;
}

function optionsOf(options: boolean | ChangeTrackerOptions): ChangeTrackerOptions {
  return typeof options === "boolean" ? { initial: { written: options, riskAccepted: false, epochs: {} } } : options;
}

export function createChangeTracker(options: boolean | ChangeTrackerOptions = false): ChangeTracker {
  const { initial, shared } = optionsOf(options);
  let written = initial?.written ?? false;
  let riskAccepted = initial?.riskAccepted ?? false;
  let count = 0;
  const restoredBase: EpochSnapshot = { epochs: initial?.epochs ?? {}, ownBumps: 0 };
  const cross: CrossState = { base: restoredBase, seen: restoredBase, foreign: false, other: undefined };
  // One chain for bumps and looks, so a look never lands between a bump's file write and its own count.
  let chain: Promise<void> = Promise.resolve();
  const enqueue = (step: () => Promise<void>): Promise<void> => {
    chain = chain.then(step).catch(() => {
      cross.foreign = true;
    });
    return chain;
  };
  if (shared && initial === undefined) {
    // The creation snapshot: a fresh tracker starts from today's rule; an epoch that advances later counts.
    void enqueue(async () => {
      const now = await shared.snapshot();
      cross.base = now;
      cross.seen = now;
    });
  }
  // A look adopts what the user was asked about: the epochs seen by the last refresh, never a later read.
  const adoptSeen = (): void => {
    cross.base = cross.seen;
    cross.foreign = false;
  };
  return {
    crossProcess: shared !== undefined,
    changed: () => (written && !riskAccepted) || cross.foreign || cross.other !== undefined,
    note: () => {
      written = true;
      count += 1;
      if (shared) void enqueue(() => shared.bump());
    },
    approved: () => {
      written = false;
      adoptSeen();
    },
    acceptRisk: () => {
      riskAccepted = true;
      adoptSeen();
    },
    forgetRisk: () => {
      riskAccepted = false;
    },
    writes: () => count,
    state: () => ({ written: written || cross.foreign, riskAccepted: riskAccepted && !cross.foreign, epochs: cross.base.epochs }),
    refresh: () => {
      if (!shared) return Promise.resolve();
      return enqueue(async () => {
        const looked = await shared.observe(cross.base);
        cross.seen = looked.snapshot;
        if (looked.advanced) cross.foreign = true;
        const [first] = await shared.otherAgents();
        cross.other = first === undefined ? undefined : { client: first.client, since: first.since };
      });
    },
    otherAgent: () => cross.other,
    settled: () => chain,
  };
}

const MAY_CHANGE: ReadonlySet<string> = new Set(["write_file", "edit_file", "run_command", "run_subtask"]);

/** A resumed history in which the AI wrote a file, ran a command or a subtask: its changes are on disk now. */
export function historyMayHaveChanged(history: readonly HistoryEntry[]): boolean {
  return history.some((entry) => entry.role === "assistant" && entry.toolCalls.some((call) => MAY_CHANGE.has(call.name)));
}
