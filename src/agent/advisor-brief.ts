/**
 * What the automatic advisor reads when the loop detector fires (A3): the turn's objective, the last
 * calls (name, start of the arguments, exit code, first error line), the attempt ledger and the files
 * changed. Pure; the loop redacts the result before sending it.
 */
import { attemptLedger, toolResultsById } from "./attempt-ledger.js";
import { firstErrorLine } from "./guards.js";
import type { HistoryEntry, ToolCall } from "./types.js";

/** How many of the latest calls the advisor sees. */
export const ADVISOR_RECENT_CALLS = 8;
const ARGS_CHARS = 120;
const OBJECTIVE_CHARS = 600;

const RUN_OUTCOME = /^(?:exit -?\d+|timed out after \d+ s|killed|stopped by the user|did not start)/u;
const FAILED_RESULT = /error|not found|failed|cannot|can't|unable|denied|invalid|not run|exception/iu;

export interface AdvisorBriefInput {
  /** The user's own text of the turn. */
  readonly objective?: string;
  readonly history: readonly HistoryEntry[];
  readonly filesChanged: readonly { readonly path: string }[];
  readonly loop: { readonly kind: string; readonly summary: string };
}

export interface AdvisorBrief {
  readonly question: string;
  readonly context: string;
}

const clip = (text: string, max: number): string => {
  const line = text.replace(/\s+/gu, " ").trim();
  return line.length <= max ? line : `${line.slice(0, max - 1)}…`;
};

/** `- run_command({"command":"npm run build"}) → exit 1 · src/x.ts:5:0: ERROR: …` */
function callLine(call: ToolCall, content: string | undefined): string {
  const head = `- ${call.name}(${clip(call.args, ARGS_CHARS)})`;
  if (content === undefined) return `${head} → no result`;
  const first = content.split("\n")[0]?.trim() ?? "";
  const outcome = RUN_OUTCOME.exec(first)?.[0];
  const failed = outcome !== undefined ? !/^exit 0$/u.test(outcome) : FAILED_RESULT.test(first);
  const error = failed ? firstErrorLine(content) : "";
  return `${head} → ${outcome ?? (failed ? "failed" : "ok")}${error === "" ? "" : ` · ${error}`}`;
}

export function advisorBrief(input: AdvisorBriefInput): AdvisorBrief {
  const results = toolResultsById(input.history);
  const calls = input.history.flatMap((entry) => (entry.role === "assistant" ? entry.toolCalls : [])).slice(-ADVISOR_RECENT_CALLS);
  const ledger = attemptLedger([input.history], results);
  const files = input.filesChanged.map((file) => file.path);
  const objective = input.objective === undefined ? "" : ` The user's objective for this turn: "${clip(input.objective, OBJECTIVE_CHARS)}".`;
  const question = `The coding agent hit a loop (${input.loop.kind}): ${input.loop.summary}.${objective} Give 2-3 short concrete steps to break out of it.`;
  const context = [
    `Last ${calls.length} tool calls (newest last):`,
    ...calls.map((call) => callLine(call, results.get(call.id))),
    ...(files.length === 0 ? [] : [`Files changed this turn: ${files.join(", ")}`]),
    // The ledger's own first line says steps were removed: true for the model's history, not here.
    ...(ledger === undefined || ledger.role !== "user" ? [] : ["", "Attempt ledger (this session):", ...ledger.text.split("\n").slice(1)]),
  ].join("\n");
  return { question, context };
}
