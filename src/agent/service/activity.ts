import type { ActivityKind } from "./service-event.js";

/**
 * The service's one activity (web spec §1.4 "One activity per service"): a turn, compact, plan, advisor,
 * the user's `!` command, a sandbox open or a restart. A second one while one runs is refused, so neither
 * client can start two; input that arrives meanwhile goes to the type-ahead queue (input-queue.ts).
 * `abort()` is Esc: it aborts the running activity's signal (the service then cancels its turn prompts).
 */

/** Another activity is running, or an input accepted as `started` owns the slot before its own activity ("input"). */
export class ActivityBusyError extends Error {
  constructor(readonly running: ActivityKind | "input", readonly requested: ActivityKind) {
    super(`Another activity is running (${running}); ${requested} was not started.`);
    this.name = "ActivityBusyError";
  }
}

/** The service was closed (park, shutdown): no activity starts any more (S3-R3-03). */
export class ServiceClosedError extends Error {
  constructor(readonly requested: ActivityKind) {
    super(`The project was closed; ${requested} was not started.`);
    this.name = "ServiceClosedError";
  }
}

/** The input that asked for this activity was aborted (Esc, /abort, Parar) before it: nothing of it runs. */
export class ActivityAbortedError extends Error {
  constructor(readonly requested: ActivityKind) {
    super(`The input was stopped; ${requested} was not started.`);
    this.name = "ActivityAbortedError";
  }
}

export interface Activity {
  /** The running activity, or undefined when idle. */
  current(): ActivityKind | undefined;
  /** The running activity's signal (aborted after abort()), or undefined when idle. */
  signal(): AbortSignal | undefined;
  /** Runs `work` as the one activity; rejects with ActivityBusyError while another runs. */
  run<T>(kind: ActivityKind, work: (signal: AbortSignal) => Promise<T>): Promise<T>;
  /** Aborts the running activity's signal; nothing when idle. */
  abort(): void;
}

export interface ActivityEvents {
  /** Called when an activity starts and when it ends (also after it threw). */
  readonly changed: (kind: ActivityKind, state: "start" | "end") => void;
}

export function createActivity(events: ActivityEvents): Activity {
  let running: { readonly kind: ActivityKind; readonly controller: AbortController } | undefined;
  return {
    current: () => running?.kind,
    signal: () => running?.controller.signal,
    async run(kind, work) {
      if (running) throw new ActivityBusyError(running.kind, kind);
      const mine = { kind, controller: new AbortController() };
      running = mine;
      events.changed(kind, "start");
      try {
        return await work(mine.controller.signal);
      } finally {
        if (running === mine) running = undefined;
        events.changed(kind, "end");
      }
    },
    abort() {
      running?.controller.abort();
    },
  };
}
