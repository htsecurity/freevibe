import type { SessionHandoff, SessionSummary } from "../agent/session-store.js";

/**
 * The turn-end handoff block (no model call): the session's objective, the files it changed, the
 * last failing command with the first line of its error, and how the turn ended. The controller
 * folds turn events into a HandoffState and stores `handoffOf(state, stoppedBy)` at every turn end;
 * a resume seeds the state from the stored block so the objective and files carry over.
 */

/** Longest stored objective, command or error line (code points, ellipsis included). */
export const HANDOFF_TEXT_CHARS = 160;
/** Files kept in the block (the most recent ones). */
export const HANDOFF_MAX_FILES = 12;

export interface HandoffState {
  readonly objective?: string;
  readonly files: readonly string[];
  readonly failing?: SessionHandoff["failing"];
}

export const EMPTY_HANDOFF: HandoffState = Object.freeze({ files: Object.freeze([]) });

const ERROR_LINE = /\b(?:error|err!|failed|failure|fatal|exception|cannot|could not|not found|traceback|panic)\b|✗/iu;

/** Whitespace folded to single spaces, cut to `max` code points with an ellipsis. */
export function oneLine(text: string, max = HANDOFF_TEXT_CHARS): string {
  const chars = Array.from(text.replace(/\s+/gu, " ").trim());
  return chars.length <= max ? chars.join("") : `${chars.slice(0, max - 1).join("")}…`;
}

/** The first line that reads like an error, else the first non-empty line, else "". */
export function firstErrorLine(output: string): string {
  const lines = output.split(/\r?\n/u).map((row) => row.trim()).filter((row) => row.length > 0);
  return oneLine(lines.find((row) => ERROR_LINE.test(row)) ?? lines[0] ?? "");
}

/** A resumed session's state: its stored block, else its first prompt as the objective. */
export function seedHandoff(stored: SessionHandoff | undefined, firstPrompt: string): HandoffState {
  if (stored) {
    return {
      objective: stored.objective,
      files: stored.files.slice(-HANDOFF_MAX_FILES),
      ...(stored.failing ? { failing: stored.failing } : {}),
    };
  }
  const objective = oneLine(firstPrompt);
  return objective ? { ...EMPTY_HANDOFF, objective } : EMPTY_HANDOFF;
}

/** The first user message becomes the objective; later messages leave it alone. */
export function noteObjective(state: HandoffState, text: string): HandoffState {
  if (state.objective) return state;
  const objective = oneLine(text);
  return objective ? { ...state, objective } : state;
}

/** Changed files, most recent last, without duplicates. */
export function noteFiles(state: HandoffState, paths: readonly string[]): HandoffState {
  if (paths.length === 0) return state;
  const files = [...state.files.filter((file) => !paths.includes(file)), ...paths];
  return { ...state, files: files.slice(-HANDOFF_MAX_FILES) };
}

/**
 * A finished command: a non-zero exit (or none, e.g. killed) becomes the last failure; a clean run
 * of the same command clears it.
 */
export function noteCommand(state: HandoffState, command: { readonly text: string; readonly exitCode: number | null }, output: string): HandoffState {
  const text = oneLine(command.text);
  if (command.exitCode === 0) {
    if (state.failing?.command !== text) return state;
    return state.objective === undefined ? { files: state.files } : { objective: state.objective, files: state.files };
  }
  return { ...state, failing: { command: text, error: firstErrorLine(output) } };
}

/** The block to store at a turn end. */
export function handoffOf(state: HandoffState, stoppedBy: string | undefined): SessionHandoff {
  return {
    objective: state.objective ?? "",
    files: [...state.files],
    ...(state.failing ? { failing: state.failing } : {}),
    ended: stoppedBy ?? "done",
  };
}

/** How recent a session must be for the welcome to offer `/continuar`. */
export const RECENT_SESSION_MS = 24 * 60 * 60 * 1_000;

/** The newest session other than `currentId` (the one this app is writing), if any. */
export function previousSession(sessions: readonly SessionSummary[], currentId: string | undefined): SessionSummary | undefined {
  return sessions.find((session) => session.id !== currentId);
}

/** The welcome's "last session" facts, when that session was updated less than 24 h ago. */
export function recentSession(session: SessionSummary | undefined, now: number): { readonly ageMs: number; readonly firstPrompt: string } | undefined {
  if (!session) return undefined;
  const ageMs = Math.max(0, now - session.updatedAt);
  return ageMs < RECENT_SESSION_MS ? { ageMs, firstPrompt: session.firstPrompt } : undefined;
}
