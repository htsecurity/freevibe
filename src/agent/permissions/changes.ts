/**
 * Whether the AI has written anything since the user last approved running the project's code: a file
 * tool wrote (or tried to), or a command ran that is neither on the read-only auto-run list nor a plain
 * project task. Auto mode on the host runs `npm test`, `pytest`, `make`… without a prompt only while
 * this is clean: a test file or a package.json script is ordinary code the model can rewrite, so after
 * a write running it is running whatever the model wrote (policy.ts autoRuns). A project task the user
 * approved on the host (its prompt answered, or Full; not a stored grant) makes it clean again; "Yes for this session, I
 * understand the risk" on the dirty card keeps it clean for the rest of the session (a new or resumed
 * session asks again, like the grants). Owned by the app for the whole run; shared with subtask children.
 */
import type { HistoryEntry } from "../types.js";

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
}

export function createChangeTracker(initiallyChanged = false): ChangeTracker {
  let written = initiallyChanged;
  let riskAccepted = false;
  return {
    changed: () => written && !riskAccepted,
    note: () => {
      written = true;
    },
    approved: () => {
      written = false;
    },
    acceptRisk: () => {
      riskAccepted = true;
    },
    forgetRisk: () => {
      riskAccepted = false;
    },
  };
}

const MAY_CHANGE: ReadonlySet<string> = new Set(["write_file", "edit_file", "run_command", "run_subtask"]);

/** A resumed history in which the AI wrote a file, ran a command or a subtask: its changes are on disk now. */
export function historyMayHaveChanged(history: readonly HistoryEntry[]): boolean {
  return history.some((entry) => entry.role === "assistant" && entry.toolCalls.some((call) => MAY_CHANGE.has(call.name)));
}
