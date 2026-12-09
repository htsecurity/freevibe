/**
 * AI-authored content written into the project by the service, outside the agent's own tools (web spec
 * §1.4 ChangeTracker, F2): the sandbox apply (sandbox-control.ts) and undo (it can restore what an
 * earlier turn wrote). Each notes the ChangeTracker before its first write, and waits for the
 * cross-process epoch bump, so Auto on the host asks before the next project task even in another
 * process; and notes again in a `finally` when the write throws, since a half-done write still counts.
 * Both clients use these helpers; tests/service-project-writes-f2.test.ts lists the write paths.
 */
import type { ChangeTracker } from "../permissions/changes.js";
import type { UndoJournal } from "../undo.js";

/** The part of the ChangeTracker a project write needs. */
export type WriteTracker = Pick<ChangeTracker, "note" | "settled">;

/**
 * Runs `write` with a hook it calls before each project write: the first call notes the tracker and
 * waits for the bump. When `write` throws, the tracker is noted (again). When it returns without having
 * called the hook but `wrote(result)` says files changed (a caller's own writer), it is noted then.
 */
export async function notingWrites<T>(changes: WriteTracker, write: (beforeWrite: () => Promise<void>) => Promise<T>, wrote: (result: T) => boolean): Promise<T> {
  let noted = false;
  const beforeWrite = async (): Promise<void> => {
    if (noted) return;
    noted = true;
    changes.note();
    await changes.settled();
  };
  let result: T;
  try {
    result = await write(beforeWrite);
  } catch (error: unknown) {
    changes.note();
    throw error;
  }
  if (!noted && wrote(result)) changes.note();
  return result;
}

export interface UndoNotedInput {
  readonly journal: Pick<UndoJournal, "undo">;
  readonly planId: string;
  readonly overwriteChanged: boolean;
  readonly changes: WriteTracker;
}

/** /deshacer: notes before the journal restores anything, and again if the restore throws. */
export async function undoNoted(input: UndoNotedInput): ReturnType<UndoJournal["undo"]> {
  const { journal } = input;
  return notingWrites(input.changes, async (beforeWrite) => {
    await beforeWrite();
    return journal.undo(input.planId, { overwriteChanged: input.overwriteChanged });
  }, () => false);
}
