/**
 * The attempt ledger (§6.3 step 2): when pruning drops old message groups, one deterministic user note
 * takes their place, listing the commands that were tried (exit code and first error line) and the
 * files that were changed, so the model does not redo work it can no longer see.
 *
 * Pure: built from the dropped groups and the ORIGINAL tool results (step 1 may already have blanked
 * them), never stored in the session history; planRequest rebuilds it for every request.
 */
import type { HistoryEntry, ToolCall } from "./types.js";

export const ATTEMPT_LEDGER_PREFIX = "[Attempt ledger: earlier steps were removed to save space]";
/** Most commands listed (the newest ones). */
export const LEDGER_MAX_COMMANDS = 20;
/** Most changed files listed (the most recently changed ones). */
export const LEDGER_MAX_FILES = 15;
/** Longest command text and error line kept, in characters. */
export const LEDGER_MAX_COMMAND_CHARS = 160;
export const LEDGER_MAX_ERROR_CHARS = 160;

const CHANGED = /^(Created|Wrote|Appended to|Edited) /u;
const FILE_TOOLS: ReadonlySet<string> = new Set(["write_file", "edit_file"]);
const ERROR_LINE = /error|err!|failed|failure|not found|cannot|can't|unable|denied|missing|invalid|exception|traceback|E\d{3}/iu;

interface CommandAttempt {
  readonly command: string;
  readonly outcome: string;
  readonly errorLine?: string;
}

const clip = (text: string, max: number): string => {
  const line = text.replace(/\s+/gu, " ").trim();
  return line.length <= max ? line : `${line.slice(0, max - 1)}…`;
};

function argOf(call: ToolCall, key: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(call.args);
    if (typeof parsed !== "object" || parsed === null) return undefined;
    const value: unknown = (parsed as Record<string, unknown>)[key];
    return typeof value === "string" && value.trim() !== "" ? value : undefined;
  } catch {
    return undefined;
  }
}

/** run_command's first line is its header (`exit 1 · 2.1 s`, `timed out …`); the body follows. */
function commandAttempt(command: string, content: string | undefined): CommandAttempt {
  if (content === undefined) return { command, outcome: "no result" };
  const [header = "", ...body] = content.split("\n");
  const outcome = clip(header.replace(/ · [\d.,]+ s$/u, ""), 60);
  const failed = !/^exit 0\b/u.test(header);
  const errorLine = failed ? (body.find((line) => ERROR_LINE.test(line)) ?? body.find((line) => line.trim() !== "")) : undefined;
  return { command, outcome, ...(errorLine === undefined ? {} : { errorLine: clip(errorLine, LEDGER_MAX_ERROR_CHARS) }) };
}

function attemptsOf(groups: readonly (readonly HistoryEntry[])[], results: ReadonlyMap<string, string>): { readonly commands: readonly CommandAttempt[]; readonly files: readonly string[] } {
  const calls = groups.flat().flatMap((entry) => (entry.role === "assistant" ? entry.toolCalls : []));
  const commands = calls.flatMap((call) => {
    const command = call.name === "run_command" ? argOf(call, "command") : undefined;
    return command === undefined ? [] : [commandAttempt(clip(command, LEDGER_MAX_COMMAND_CHARS), results.get(call.id))];
  });
  const changed = calls.flatMap((call) => {
    const file = FILE_TOOLS.has(call.name) ? argOf(call, "path") : undefined;
    return file !== undefined && CHANGED.test(results.get(call.id) ?? "") ? [file] : [];
  });
  // Most recent change last, each file once.
  const files = changed.filter((file, i) => changed.lastIndexOf(file) === i);
  return { commands, files };
}

/** The ledger note for the dropped groups, or undefined when they hold no command or file change. */
export function attemptLedger(groups: readonly (readonly HistoryEntry[])[], results: ReadonlyMap<string, string>): HistoryEntry | undefined {
  const { commands, files } = attemptsOf(groups, results);
  if (commands.length === 0 && files.length === 0) return undefined;
  const shownCommands = commands.slice(-LEDGER_MAX_COMMANDS);
  const shownFiles = files.slice(-LEDGER_MAX_FILES);
  const lines = [
    ATTEMPT_LEDGER_PREFIX,
    ...(shownCommands.length === 0 ? [] : ["Commands already tried (do not repeat a failed one unchanged):"]),
    ...shownCommands.map(({ command, outcome, errorLine }) => `- ${command} → ${outcome}${errorLine === undefined ? "" : ` · ${errorLine}`}`),
    ...(shownFiles.length === 0 ? [] : [`Files already changed: ${shownFiles.join(", ")}`]),
  ];
  return { role: "user", text: lines.join("\n") };
}

/** Every tool result's content by call id. */
export function toolResultsById(history: readonly HistoryEntry[]): ReadonlyMap<string, string> {
  return new Map(history.flatMap((entry) => (entry.role === "tool" ? [[entry.callId, entry.content] as const] : [])));
}
