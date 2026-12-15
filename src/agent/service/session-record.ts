/**
 * What the open session did that the session tools read back (web spec §1.4 changes/diff/output/thoughts;
 * P09, P21, P23): the files its turns changed (turn-end summaries) with each file's last diff (tool-end),
 * the full output of the last `run_command` or `!` run, and its thoughts (thought-log.ts). The service
 * feeds it every raw core event before redaction; readers redact and strip on the way out.
 *
 * Changed files get an opaque index the first time they appear (§2.4 `GET /changes`), counted over the
 * service's whole life and never reused, so an index from an older list never names another file (F13):
 * `POST /changes/diff` with an index this record never issued, or one whose file a new session or an
 * undo forgot, finds nothing. Changes and diffs end with their session (/nuevo, /reanudar), as in the TUI;
 * the last output and the thoughts stay, as the TUI keeps them.
 */
import type { AgentEvent, FileDiff } from "../types.js";
import { ThoughtLog, type Thought } from "./thought-log.js";

export interface ChangedFile {
  /** Opaque, issued once per path per session, never reused. */
  readonly index: number;
  readonly path: string;
  readonly added: number;
  readonly removed: number;
}

export interface SessionRecord {
  /** Locally observed, redacted changes during a consented native turn. */
  nativeChanges(diffs:readonly FileDiff[]):void;
  /** A raw core event of this session. */
  observe(event: AgentEvent): void;
  /** A `!` command's output (already redacted by the shell runner). */
  noteOutput(text: string): void;
  /** The files changed in this session, in the order they first changed. */
  changes(): readonly ChangedFile[];
  /** The last diff of a changed file, by the index changes() issued. */
  diffAt(index: number): FileDiff | undefined;
  /** The last diff of a changed file, by path (the TUI's /diff picks by path). */
  diffOf(path: string): FileDiff | undefined;
  /** The full output of the last command run, raw (the TUI's /salida). */
  output(): string | undefined;
  thoughts(): readonly Thought[];
  /** Files an undo restored: they are no longer this session's changes. */
  forget(paths: readonly string[]): void;
  /** A new or resumed session: its changes start empty. */
  newSession(): void;
}

export function createSessionRecord(now: () => number): SessionRecord {
  let nextIndex = 0;
  let changed: readonly ChangedFile[] = [];
  let diffs: ReadonlyMap<string, FileDiff> = new Map();
  let output: string | undefined;
  /** Tool calls that started (a call a guard rejected never reaches tool-start, so it shows no diff). */
  let started: ReadonlySet<string> = new Set();
  const thoughts = new ThoughtLog(now);

  const noteChanged = (file: { readonly path: string; readonly added: number; readonly removed: number }): void => {
    const existing = changed.find((item) => item.path === file.path);
    if (existing !== undefined) {
      changed = changed.map((item) => (item.path === file.path ? { ...item, added: file.added, removed: file.removed } : item));
      return;
    }
    changed = [...changed, { index: nextIndex, path: file.path, added: file.added, removed: file.removed }];
    nextIndex += 1;
  };

  const observe = (event: AgentEvent): void => {
    switch (event.type) {
      case "attempt": thoughts.attempt(); return;
      case "reasoning": thoughts.reasoning(event.chars, event.text); return;
      case "answer": case "error": thoughts.endStep(); return;
      case "tool-start":
        thoughts.endStep();
        started = new Set([...started, event.call.id]);
        return;
      case "tool-end": {
        if (!started.has(event.callId)) return;
        started = new Set([...started].filter((id) => id !== event.callId));
        if (event.result.diff !== undefined) diffs = new Map([...diffs, [event.result.diff.path, event.result.diff]]);
        if (event.name === "run_command" && !event.declined) output = event.result.fullOutput ?? event.result.content;
        return;
      }
      case "turn-end":
        thoughts.endStep();
        for (const file of event.summary.filesChanged) noteChanged(file);
        return;
      default:
        return;
    }
  };

  return {
    observe,
    nativeChanges(values){
      const next=new Map(diffs);
      for(const value of values){noteChanged(value);next.set(value.path,value);}
      diffs=next;
    },
    noteOutput: (text) => { output = text; },
    changes: () => changed,
    diffAt(index) {
      const file = changed.find((item) => item.index === index);
      return file === undefined ? undefined : diffs.get(file.path);
    },
    diffOf: (path) => (changed.some((item) => item.path === path) ? diffs.get(path) : undefined),
    output: () => output,
    thoughts: () => thoughts.thoughts,
    forget(paths) {
      const gone = new Set(paths);
      changed = changed.filter((item) => !gone.has(item.path));
      diffs = new Map([...diffs].filter(([path]) => !gone.has(path)));
    },
    newSession() {
      changed = [];
      diffs = new Map();
      started = new Set();
    },
  };
}
