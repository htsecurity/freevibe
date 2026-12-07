/**
 * The §6.4 guards, as pure checks the loop applies (each judged by the extra requests it costs), and
 * the fixed tool-result texts the model gets back. Tool results are English (§6.1); user-facing copy
 * lives in the views, which render the loop's typed notices and stop reasons.
 */
import { createHash } from "node:crypto";
import type { PrivacyClass } from "../usage/types.js";
import { coerceToolName, TOOL_NAMES } from "./tools/coerce.js";
import type { ChatEvent, HistoryEntry, ToolCall, ToolResult } from "./types.js";

/** §6.4: requests per user turn (`/ajustes`). */
export const DEFAULT_STEP_CAP = 30;
/** Malformed or invalid arguments this many times in a row stop the turn. */
export const MALFORMED_LIMIT = 3;
/**
 * The same call (tool + sorted-key args) giving the same result this many times in a row, with no file
 * change or state-changing command in between, is a repeat: the model gets SAME_RESULT_NOTE. Only the
 * next one asks an interactive user; a host nobody answers never stops on a repeat (it escalates).
 */
export const REPEAT_LIMIT = 3;
/**
 * Where nobody answers, the identical result this many times in a row (the note came at REPEAT_LIMIT, the
 * escalation one later) ends the turn with a status report as "stuck" instead of running to the step cap.
 */
export const REPEAT_STOP_AFTER = REPEAT_LIMIT + 3;
/** The same call failing with the same error this many times adds REPEATED_FAILURE_NOTE. */
export const SAME_FAILURE_LIMIT = 2;
/** §6.7: a 429 whose wait is at most this is counted down and resent without asking. */
export const COUNTDOWN_MAX_MS = 120_000;
/** Benches (§6.4): empty answers, broken streams and markup leaks for 2 min, a stall for 10 min. */
export const SHORT_BENCH_MS = 2 * 60_000;
export const STALL_BENCH_MS = 10 * 60_000;

export const LENGTH_CUT_RESULT = "cut off by the length limit; not run; write smaller pieces (write_file append=true or edit_file)";
export const REPEATED_FAILURE_NOTE = "This exact call already failed twice; change approach.";
export const DIAGNOSTIC_NOTE = "The same compiler diagnostic keeps recurring. Change the approach: inspect and correct the source named in the error before rerunning the build.";
export const INTERRUPTED_RESULT = "interrupted by the user";
export const SKIPPED_RESULT = "not run: the turn stopped before this call";
export const DECLINED_RESULT = "The user declined this action and stopped the turn. Do not retry it.";
export const UNKNOWN_FINISH_RESULT =
  "not run: the answer ended without a finish reason and some tool arguments were incomplete JSON; send the calls again";
/** The request before the step cap ends with this note (tools kept for the cache, never run), so the turn ends with a status report. */
export const WRAP_UP_NOTE = "You have reached the step limit for this turn. Do not call tools. Reply now with: what is done, what is left, and the next step (the user can type \"continue\" to go on).";
/** The request after REPEAT_STOP_AFTER identical results where nobody answers: no tools, a status report. */
export const REPEAT_WRAP_UP_NOTE = "You keep making the same call and getting the same result, so this turn stops here. Do not call tools. Reply now with: what is done, what is left, what blocks you, and the next step.";
/**
 * Appended to a summary or wrap-up request the model answered with a tool call only: the same request (tools
 * included, so the cached prefix holds) asked once more, firmer.
 */
export const FORK_NO_TOOLS_NOTE = "Tools are not available for this reply. Do not call any tool: answer now with text only.";
/** In auto-edit, a sandbox or under a /maxcost ceiling a turn may go on alone up to this many times the step cap. */
export const STEP_CAP_EXTENSION = 3;
/** §15.10.2: added once as a user note when beforeRequest says `landingNote`. */
export const LANDING_NOTE = "You are close to the limit for this task. Finish now: summarise what is done, what is left, and stop calling tools.";

export const declinedWithNote = (note: string): string => `The user declined this action and said: ${note}`;
export const repeatedWithNote = (note: string): string => `Not run: you repeated the same call with the same result ${REPEAT_LIMIT} times. The user says: ${note}`;
/** Added to a repeat's result: the call and its result are the same as the last runs, and nothing changed. */
export const sameResultNote = (firstLine: string): string => `Same call, same result: ${firstLine}; nothing changed since the last run, so change approach.`;
export const unknownToolResult = (name: string, available: readonly string[]): string =>
  `Unknown tool "${name.slice(0, 60)}". Use one of: ${available.join(", ")}.`;

/* ───────────────────────── Answer checks ───────────────────────── */

const KNOWN = [...TOOL_NAMES, "read", "write", "edit", "str_replace", "ls", "list", "glob", "list_directory", "search", "grep_search", "bash", "shell", "exec", "execute", "run_shell_command"];
const JSON_CALL = new RegExp(`\\{\\s*"name"\\s*:\\s*"(?:functions\\.)?(?:${KNOWN.join("|")})"\\s*,\\s*"arguments"`, "i");
const TAG_CALL = /<\s*\|?\s*tool_call\s*\|?\s*>/i;

/** Tool-call markup written as text (§6.4): `<tool_call>`, `<|tool_call|>`, `{"name":"<known tool>","arguments"`. */
export function hasToolMarkup(text: string): boolean {
  return TAG_CALL.test(text) || JSON_CALL.test(text);
}

export function hasCodeFence(text: string): boolean {
  return /(^|\n)\s*(```|~~~)/.test(text);
}

const isPlainObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function parseArgs(args: string): unknown {
  if (args.trim() === "") return {};
  try {
    return JSON.parse(args) as unknown;
  } catch {
    return undefined;
  }
}

/** A15.6: every call's arguments parse as a JSON object (empty counts as `{}`). */
export function argsAreObjects(calls: readonly ToolCall[]): boolean {
  return calls.every((call) => isPlainObject(parseArgs(call.args)));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (!isPlainObject(value)) return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sortKeys(value[key])]));
}

/** Tool name (coerced) + sorted-key JSON args; unparsable args are compared as written. */
export function callSignature(call: ToolCall): string {
  const name = coerceToolName(call.name) ?? call.name.trim().toLowerCase();
  const parsed = parseArgs(call.args);
  return `${name} ${parsed === undefined ? call.args : JSON.stringify(sortKeys(parsed))}`;
}

export type FinishKind = "empty" | "length-cut" | "unknown-malformed" | "markup-leak" | "calls" | "text";

/**
 * What the loop does with a finished answer. Empty: no text and no calls, `tool_calls` with no calls,
 * or a reasoning-only `length` stop. `length` with calls never runs them. A `[DONE]` with no finish
 * reason runs its calls only if every call's arguments parse as an object (A15.6). Markup in a text
 * answer counts only when tools were offered.
 */
export function classifyFinish(finish: Extract<ChatEvent, { type: "finish" }>, toolsOffered: boolean): FinishKind {
  const calls = finish.toolCalls;
  if (calls.length === 0 && (finish.text.trim() === "" || finish.reason === "tool_calls")) return "empty";
  if (calls.length > 0 && finish.reason === "length") return "length-cut";
  if (calls.length > 0 && finish.reason === "unknown" && !argsAreObjects(calls)) return "unknown-malformed";
  if (calls.length > 0) return "calls";
  return toolsOffered && hasToolMarkup(finish.text) ? "markup-leak" : "text";
}

/* ───────────────────────── Counters ───────────────────────── */

/** Immutable counts by key. */
export type Counts = ReadonlyMap<string, number>;
export const NO_COUNTS: Counts = new Map();

export function bump(counts: Counts, key: string): { readonly counts: Counts; readonly times: number } {
  const times = (counts.get(key) ?? 0) + 1;
  return { counts: new Map([...counts, [key, times]]), times };
}

/** A call that did not run: its result for the model. */
export const notRun = (content: string): ToolResult => ({ content, ok: false, summary: { es: "no se ejecutó", en: "not run" } });

/** §6.4: the same call failing with the same error SAME_FAILURE_LIMIT times gets REPEATED_FAILURE_NOTE. */
export function noteRepeatedFailure(failures: Counts, call: ToolCall, result: ToolResult): { readonly counts: Counts; readonly result: ToolResult } {
  if (result.ok) return { counts: failures, result };
  const { counts, times } = bump(failures, `${callSignature(call)}\u0000${result.content}`);
  return { counts, result: times >= SAME_FAILURE_LIMIT ? { ...result, content: `${result.content}\n${REPEATED_FAILURE_NOTE}` } : result };
}

/* ───────────────────────── Results ───────────────────────── */

const RUN_HEADER = /^(?:exit -?\d+|timed out after \d+ s|killed|stopped by the user|did not start)\b/;
const RUN_TIME = / · \d+(?:[.,]\d+)? s\b/g;
const FIRST_LINE_MAX = 200;

/** What makes two results the same: the content without the run time in a command's header line. */
export function resultFingerprint(content: string): string {
  const [head = "", ...rest] = content.split("\n");
  const stable = RUN_HEADER.test(head) ? [head.replace(RUN_TIME, ""), ...rest].join("\n") : content;
  return createHash("sha256").update(stable).digest("hex");
}

/** Noise before the real error: npm script echoes and known warnings. */
const KNOWN_WARNING = [
  /^>\s/,
  /^npm (?:warn|notice)\b/i,
  /^\(node:\d+\) \w*Warning/,
  /\b(?:Deprecation|Experimental)Warning\b/,
  /^the cjs build of vite's node api is deprecated/i,
  /^(?:warning|warn)\b[:\s]/i,
  /^RUN\s+v\d/,
];

/** Headers that only introduce the details ("error during build:", "src/a.ts:12:2:") end with a colon. */
const meaningful = (line: string): boolean => line !== "" && !line.endsWith(":") && !KNOWN_WARNING.some((pattern) => pattern.test(line));

const FAILED_RUN = /^(?:exit [1-9]\d*|exit -\d+|timed out after \d+ s|killed)\b/;
/** A failing test file or test (vitest/jest `FAIL`, pytest `FAILED`). */
const TEST_FAILURE = /^((?:FAIL|FAILED|×|✗)\s+(?:\S+\.(?:test|spec)\.\w+.*|\S+\.py::.+))$/;
const DIAGNOSTICS: readonly RegExp[] = [
  /^(?:.*:\d+:\d+:\s*)?ERROR:\s+(.+)$/,
  /^(?:✘\s+)?\[ERROR\]\s+(.+)$/,
  /^(?:.*\(\d+,\d+\):\s*|.*:\d+:\d+\s+-\s+)?error (TS\d+:\s+.+)$/,
  TEST_FAILURE,
];
const DIAGNOSTIC_MAX = 240;

/**
 * The first structured compiler or test error in a failed run_command result (esbuild `ERROR:` and
 * `[ERROR]`, `error TSxxxx`, a failing test file). The same across source locations and wrapper
 * commands; stack traces, exit codes, timings and warnings are skipped.
 */
export function compilerDiagnostic(content: string): string | undefined {
  if (!FAILED_RUN.test(content)) return undefined;
  for (const raw of content.split("\n").slice(1)) {
    const line = raw.trim();
    const diagnostic = DIAGNOSTICS.map((pattern) => pattern.exec(line)?.[1]).find((match) => match !== undefined);
    if (diagnostic) return diagnostic.replace(/\s+/g, " ").slice(0, DIAGNOSTIC_MAX);
  }
  return undefined;
}

/** A line that says why a test failed: an error, an assertion, an expected or received value. */
const FAILURE_DETAIL = /\b(?:\w*Error|\w*Exception|assert\w*|expected|received)\b/i;
/** Stack frames and code frames: they move with every edit, so they never tell two failures apart. */
const FRAME = /^(?:❯|at\s|→)|:\d+:\d+\)?$|^\d*\s*\|/;
const DETAIL_WINDOW = 16;

/**
 * Why the first failing test in a failed run_command result failed: its error, assertion, expected and
 * received lines (up to the next failing test), without stack frames, code frames or timings. The same
 * test failing with another assertion is another failure: that is a TDD loop making progress.
 */
export function testFailureDetail(content: string): string | undefined {
  if (!FAILED_RUN.test(content)) return undefined;
  const lines = content.split("\n").slice(1).map((line) => line.trim().replace(/\s+/g, " "));
  const start = lines.findIndex((line) => TEST_FAILURE.test(line));
  if (start < 0) return undefined;
  const block = lines.slice(start + 1, start + 1 + DETAIL_WINDOW);
  const end = block.findIndex((line) => TEST_FAILURE.test(line));
  const detail = (end < 0 ? block : block.slice(0, end)).filter((line) => FAILURE_DETAIL.test(line) && !FRAME.test(line));
  return detail.length === 0 ? undefined : detail.join("\n").slice(0, DIAGNOSTIC_MAX);
}

/** "continue", "sigue", "continúa"… : the user wants the same task to go on. */
export function isContinuation(text: string): boolean {
  return /^(?:continue|continúa|continua|continuar|sigue|seguir)[.!?]*$/iu.test(text.trim());
}

/** Notes the agent stored as user messages (ledger, loop detector, summary, landing) start with "[". */
export const isAgentNote = (text: string): boolean => text.trimStart().startsWith("[");

const CONTINUED_HISTORY_LIMIT = 160;

/** A finished tool call of the task a continuation prompt goes on with. */
export interface ContinuedCall {
  readonly call: ToolCall;
  readonly content: string;
}

/**
 * The tool calls (oldest first) of the task that `prompt` continues: back to the last user message
 * that is neither a continuation nor an agent note. Nothing when `prompt` starts a new task.
 */
export function continuedCalls(history: readonly HistoryEntry[], prompt: string): readonly ContinuedCall[] {
  if (!isContinuation(prompt)) return [];
  const recent = history.slice(-CONTINUED_HISTORY_LIMIT);
  const start = recent.findLastIndex((entry) => entry.role === "user" && !isContinuation(entry.text) && !isAgentNote(entry.text));
  const task = recent.slice(start + 1);
  const results = new Map(task.flatMap((entry) => (entry.role === "tool" ? [[entry.callId, entry.content] as const] : [])));
  return task.flatMap((entry) =>
    entry.role === "assistant" ? entry.toolCalls.flatMap((call) => {
      const content = results.get(call.id);
      return content === undefined ? [] : [{ call, content }];
    }) : []);
}

/** The line that says what went wrong: the first line after a command's header that is not noise. */
export function firstErrorLine(content: string): string {
  const diagnostic = compilerDiagnostic(content);
  if (diagnostic !== undefined) return diagnostic;
  const lines = content.split("\n").map((line) => line.trim().replace(/\s+/g, " "));
  const body = RUN_HEADER.test(lines[0] ?? "") ? lines.slice(1) : lines;
  const line = body.find(meaningful) ?? lines.find((text) => text !== "") ?? "";
  return line.slice(0, FIRST_LINE_MAX);
}

/** The command a run_command call sends ("" for other tools or unparsable arguments). */
export function commandText(call: ToolCall): string {
  const parsed = parseArgs(call.args);
  return isPlainObject(parsed) && typeof parsed.command === "string" ? parsed.command : "";
}

const STATE_CHANGING = [
  /\b(?:npm|pnpm|yarn|bun)\s+(?:i|install|add|ci|remove|rm|uninstall|update|upgrade|link)\b/,
  /\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:build|generate|codegen|migrate)\b/,
  /\b(?:npx\s+)?(?:vite|next|tsc|webpack|rollup|esbuild|prisma)\s+(?:build|generate|migrate|-b\b|--build\b)/,
  /\b(?:pip3?|uv\s+pip)\s+install\b|\buv\s+(?:add|sync|remove)\b|\bpoetry\s+(?:add|install|remove)\b/,
  /\bcargo\s+(?:build|add|install|remove)\b|\bgo\s+(?:build|get|install|mod\s+tidy)\b/,
  /\b(?:brew|apt|apt-get|dnf|apk)\s+(?:install|add)\b|(?:^|[;&|]\s*)make\b/,
  /\bgit\s+(?:checkout|switch|reset|pull|apply|stash|merge|rebase|restore|clone)\b/,
  /(?:^|[;&|]\s*)(?:mkdir|rm|mv|cp|touch|ln)\s|\bsed\s+-i\b/,
];

/** An install, build or other command that changes the project (a repeat after it is not a repeat). */
export function changesState(command: string): boolean {
  return STATE_CHANGING.some((pattern) => pattern.test(command));
}

/* ───────────────────────── Turn summary ───────────────────────── */

export interface FileChange {
  readonly path: string;
  readonly added: number;
  readonly removed: number;
}

/** Adds one change to the turn's files, summing the lines of a path changed more than once. */
export function mergeFile(files: readonly FileChange[], change: FileChange): readonly FileChange[] {
  if (!files.some((file) => file.path === change.path)) return [...files, change];
  return files.map((file) => (file.path === change.path ? { path: file.path, added: file.added + change.added, removed: file.removed + change.removed } : file));
}

/* ───────────────────────── Privacy ───────────────────────── */

const PRIVATE: readonly PrivacyClass[] = ["no", "local"];

/** The data stays private: a local model, or a provider that does not train on it (`no`). */
export function isPrivateClass(privacy: PrivacyClass): boolean {
  return PRIVATE.includes(privacy);
}

/** §6.7 provider switch: worse when the data used to stay private (`no`, local) and no longer does. */
export function privacyWorse(from: PrivacyClass, to: PrivacyClass): boolean {
  return isPrivateClass(from) && !isPrivateClass(to);
}

/**
 * The provider-switch NOTICE warns when privacyWorse, or when the new provider trains on the data
 * (`yes`) and the old one did not (an OpenRouter or Groq session falling back to Gemini). Routing keeps
 * the binary privacyWorse: free fallbacks across opt-out/unknown/yes providers stay allowed.
 */
export function switchWarns(from: PrivacyClass, to: PrivacyClass): boolean {
  return privacyWorse(from, to) || (to === "yes" && from !== "yes");
}
