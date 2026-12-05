/**
 * Output limits (spec §4.7). Every tool result is capped before it reaches the model.
 *
 *   outBudgetChars = clamp(0.25 × (W − baseline − reserve) × 4, 2_000, 40_000)   // W unknown → 32k
 */
import { stripTerminal } from "../../lib/sanitize.js";

/** W assumed when the window is unknown (§6.3 soft budget). */
export const DEFAULT_WINDOW_TOKENS = 32_768;
export const MIN_OUT_BUDGET_CHARS = 2_000;
export const MAX_OUT_BUDGET_CHARS = 40_000;

export const READ_MAX_LINES = 2_000;
export const READ_MAX_LINE_CHARS = 500;
export const GREP_MAX_MATCHES = 200;
export const GREP_MAX_LINE_CHARS = 200;
export const LIST_MAX_ENTRIES = 500;
/** `write_file` / `edit_file` input: content up to 1 MB. */
export const MAX_WRITE_BYTES = 1024 * 1024;
/** `run_command`: the head keeps this share of the budget, the tail the rest. */
export const COMMAND_HEAD_SHARE = 0.3;

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

/** §6.3 reserve R = clamp(0.25 W, 1,024, 8,192), used when the caller does not pass one. */
export const reserveFor = (windowTokens: number): number => clamp(0.25 * windowTokens, 1_024, 8_192);

export interface BudgetInput {
  /** W in tokens; undefined when unknown. */
  readonly windowTokens?: number;
  /** Tokens already spent on the system prompt and tool schemas. */
  readonly baselineTokens: number;
  readonly reserveTokens?: number;
}

/** Character budget for one tool result. */
export function outBudgetChars(input: BudgetInput): number {
  const window = input.windowTokens !== undefined && input.windowTokens > 0 ? input.windowTokens : DEFAULT_WINDOW_TOKENS;
  const reserve = input.reserveTokens ?? reserveFor(window);
  const raw = 0.25 * (window - input.baselineTokens - reserve) * 4;
  return Math.floor(clamp(Number.isFinite(raw) ? raw : 0, MIN_OUT_BUDGET_CHARS, MAX_OUT_BUDGET_CHARS));
}

/** Cuts a line to at most `max` UTF-16 units, "…" included, never in the middle of a surrogate pair. */
export function cutLine(text: string, max: number): string {
  if (text.length <= max) return text;
  let end = Math.max(0, max - 1);
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return `${text.slice(0, end)}…`;
}

/** A progress line (`\r`-separated states) keeps only its last state. */
function lastState(line: string): string {
  const body = line.endsWith("\r") ? line.slice(0, -1) : line;
  return body.slice(body.lastIndexOf("\r") + 1);
}

/** Lines from `lines` (walked forwards or backwards) that fit in `budget` characters, counting newlines. */
function fitting(lines: readonly string[], budget: number): number {
  let used = 0;
  let count = 0;
  for (const line of lines) {
    if (used + line.length + 1 > budget) break;
    used += line.length + 1;
    count += 1;
  }
  return count;
}

/**
 * `run_command` output (§4.7): `\r` progress lines collapsed to their last state, then terminal
 * sequences stripped, then the first 30% and last 70% of the budget with `[… K lines omitted …]`.
 */
export function truncateCommandOutput(text: string, budgetChars: number): string {
  const collapsed = text.split("\n").map(lastState).join("\n");
  const clean: string = stripTerminal(collapsed);
  if (clean.length <= budgetChars) return clean;
  const lines = clean.split("\n");
  const head = fitting(lines, Math.floor(budgetChars * COMMAND_HEAD_SHARE));
  const tail = fitting([...lines].reverse(), budgetChars - Math.floor(budgetChars * COMMAND_HEAD_SHARE));
  if (head + tail >= lines.length || head + tail === 0) return cutLine(clean, budgetChars);
  const omitted = lines.length - head - tail;
  const tailLines = tail > 0 ? lines.slice(-tail) : [];
  return [...lines.slice(0, head), `[… ${omitted} lines omitted …]`, ...tailLines].join("\n");
}
