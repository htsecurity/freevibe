import { AsyncLocalStorage } from "node:async_hooks";
import { ActivityAbortedError } from "./activity.js";
import { same } from "./card-spec.js";
import type { ClientRef } from "./prompt-broker.js";
import type { QueuedItemView, ServiceEvent } from "./service-event.js";
import { TypeAheadQueue, type DrainState, type TurnOutcome } from "./type-ahead.js";

/**
 * The service's input (web spec §1.4 `input`, "One activity per service", F15): text, `!command` and
 * `/slash` from any client. One input runs at a time; what arrives meanwhile waits in the TypeAheadQueue
 * and drains in order. The queue owns the rule, not the client (S3-R2-01): nothing is taken while any
 * activity runs (a restart after the turn, an activity a client started directly); the service calls
 * wake() when an activity ends; a new input waits whenever something is already queued, so it never
 * overtakes an older one. After a turn that did not finish (Esc, deny, error, a limit) the queue comes
 * back as one `held-draft`; a queued host `!` typed before the AI wrote is held with every later item
 * (F15). Running an input is the dispatcher's job (`dispatch`): the TUI's run loop today, the service's
 * own turn, shell and slash dispatch when the web routes use it.
 *
 * `started` means the input owns the activity slot until its dispatcher returns (S3-R3-01), even while it
 * awaits before its own activity (the TUI records history and reads attachments first). The dispatcher
 * runs in its own async context (AsyncLocalStorage), so slot() tells the input's own calls from another
 * client's: the service refuses another client's activity and defers its restart until the dispatcher has
 * returned (not merely until the input's first activity ends; S3-C1-01), and after abort() refuses the
 * input's own next activity. slot() reads "free" from any context, so "an input runs" needs no context.
 */

/** Who holds the activity slot, seen from the caller: nobody, the caller's own input (aborted or not), or another input. */
export type InputSlot = "free" | "own" | "own-aborted" | "other";

export type InputAccepted =
  | { readonly status: "started" }
  | { readonly status: "queued"; readonly position: number }
  | { readonly status: "refused"; readonly code: "empty" | "closed" };

export interface InputQueueDeps {
  /** Runs one input to its end; a turn reports how it ended with `endTurn` before it resolves. */
  readonly dispatch: (text: string, by: ClientRef) => Promise<void>;
  /** The tracker's write count now and whether a `!` would run on the host (F15). */
  readonly drainFacts: () => DrainState;
  /** Another activity runs outside an input (a client called it directly): input waits for it too. */
  readonly busy: () => boolean;
  readonly emit: (event: Extract<ServiceEvent, { readonly type: "queue" | "held-draft" | "info" }>) => void;
  /** An input finished and released the slot (a restart another client asked for meanwhile may run now). */
  readonly released?: () => void;
}

export interface InputQueue {
  input(text: string, by: ClientRef): InputAccepted;
  /** A turn ended: after an unfinished one, everything queued comes back as one held draft. */
  endTurn(outcome: TurnOutcome): void;
  /** Resolves once no input runs and nothing waits to drain (queued items behind an activity wait for it). */
  idle(): Promise<void>;
  /** Starts draining what was queued while no input ran (an activity a client started directly); then idle(). */
  drainQueued(): Promise<void>;
  /** An activity ended: what waits drains now, unless an input is already draining or another activity runs. */
  wake(): void;
  queued(): readonly string[];
  /** The queued inputs with their ids, oldest first. */
  queuedItems(): readonly QueuedItemView[];
  queuedSender(id:string):ClientRef|undefined;
  /** Drops one queued input (and who sent it); false when none has that id. */
  remove(id: string): boolean;
  /** Who holds the activity slot, seen from the calling async context. */
  slot(): InputSlot;
  /** abort() while an input runs: nothing it asks for afterwards runs (its own activities are refused). */
  abortRunning(): void;
  /** No input runs after this; the queue is dropped. */
  close(): void;
}

/** The input whose dispatcher runs now: its async-context token and whether abort() stopped it. */
interface RunningInput {
  readonly token: symbol;
  readonly aborted: boolean;
}

export function createInputQueue(deps: InputQueueDeps): InputQueue {
  const queue = new TypeAheadQueue();
  /** Who queued each waiting item: the item runs as theirs. */
  let senders: readonly ClientRef[] = [];
  let draining: Promise<void> | undefined;
  let closed = false;
  /** idle() callers waiting while items sit behind an activity; woken when a drain starts or the queue empties. */
  let waiters: readonly (() => void)[] = [];
  let running: RunningInput | undefined;
  /** The async context of the dispatcher that runs now: its own calls carry its token. */
  const owner = new AsyncLocalStorage<symbol>();

  const notify = (): void => {
    const woken = waiters;
    waiters = [];
    for (const wakeUp of woken) wakeUp();
  };
  const showQueue = (): void => deps.emit({ type: "queue", items: queue.entries() });
  const hold = (draft: string, reason: "unfinished" | "shell-after-write"): void => {
    senders = [];
    showQueue();
    deps.emit({ type: "held-draft", text: draft, reason });
    notify();
  };

  const runOne = async (text: string, by: ClientRef): Promise<void> => {
    const token = Symbol("input");
    running = { token, aborted: false };
    try {
      await owner.run(token, () => deps.dispatch(text, by));
    } catch (error: unknown) {
      // The dispatcher reports its own failures; one that escapes still must not stop the queue unseen.
      // A refusal after abort() is no failure: the user stopped it and the queue was held.
      if (!(error instanceof ActivityAbortedError)) {
        deps.emit({ type: "info", tone: "error", text: same(error instanceof Error ? error.message : String(error)) });
      }
    } finally {
      running = undefined;
      deps.released?.();
    }
  };

  /** The next item to run; none while another activity runs (wake() resumes the drain when it ends). */
  const next = (): { readonly text: string; readonly by: ClientRef } | undefined => {
    if (closed || deps.busy()) return undefined;
    const taken = queue.take(deps.drainFacts());
    const [by, ...rest] = senders;
    if (taken === undefined || by === undefined) return undefined;
    if (taken.kind === "held") {
      hold(taken.draft, "shell-after-write");
      return undefined;
    }
    senders = rest;
    showQueue();
    return { text: taken.text, by };
  };

  const drain = async (first: { readonly text: string; readonly by: ClientRef }): Promise<void> => {
    try {
      for (let item: typeof first | undefined = first; item !== undefined; item = next()) await runOne(item.text, item.by);
    } finally {
      draining = undefined;
      notify();
    }
  };
  const startDrain = (first: { readonly text: string; readonly by: ClientRef }): void => {
    draining = drain(first);
    notify();
  };
  /** Starts draining what waits, when no input drains and no activity runs. */
  const pump = (): void => {
    if (draining || closed) return;
    const first = next();
    if (first) startDrain(first);
  };
  const settled = (): boolean => closed || queue.items().length === 0;

  const idle = async (): Promise<void> => {
    for (;;) {
      if (draining) {
        await draining;
        continue;
      }
      if (settled()) return;
      await new Promise<void>((resolve) => { waiters = [...waiters, resolve]; });
    }
  };

  return {
    input(text, by) {
      if (closed) return { status: "refused", code: "closed" };
      if (text.trim() === "") return { status: "refused", code: "empty" };
      if (!draining && !deps.busy() && queue.items().length === 0) {
        startDrain({ text, by });
        return { status: "started" };
      }
      queue.push(text, deps.drainFacts().writes);
      senders = [...senders, by];
      const position = queue.items().length;
      showQueue();
      // Nothing drains and nothing runs: the oldest waiting item starts now, so none is left stranded.
      pump();
      return { status: "queued", position };
    },
    endTurn(outcome) {
      const draft = queue.holdAfter(outcome);
      if (draft !== undefined) hold(draft, "unfinished");
    },
    idle,
    async drainQueued() {
      pump();
      await idle();
    },
    wake: pump,
    queued: () => queue.items(),
    queuedItems: () => queue.entries(),
    queuedSender: id => senders[queue.entries().findIndex(item=>item.id===id)],
    remove(id) {
      const index = queue.remove(id);
      if (index < 0) return false;
      senders = senders.filter((_sender, at) => at !== index);
      showQueue();
      notify();
      return true;
    },
    slot() {
      if (running === undefined) return "free";
      if (owner.getStore() !== running.token) return "other";
      return running.aborted ? "own-aborted" : "own";
    },
    abortRunning() {
      if (running !== undefined) running = { ...running, aborted: true };
    },
    close() {
      closed = true;
      queue.holdAfter({ aborted: true });
      senders = [];
      notify();
    },
  };
}
