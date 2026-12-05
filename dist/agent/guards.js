import { coerceToolName, TOOL_NAMES } from "./tools/coerce.js";
/** §6.4: requests per user turn (`/ajustes`). */
export const DEFAULT_STEP_CAP = 30;
/** Malformed or invalid arguments this many times in a row stop the turn. */
export const MALFORMED_LIMIT = 3;
/** The same call (tool + sorted-key args) this many times in a turn pauses with a question. */
export const REPEAT_LIMIT = 3;
/** The same call failing with the same error this many times adds REPEATED_FAILURE_NOTE. */
export const SAME_FAILURE_LIMIT = 2;
/** §6.7: a 429 whose wait is at most this is counted down and resent without asking. */
export const COUNTDOWN_MAX_MS = 120_000;
/** Benches (§6.4): empty answers, broken streams and markup leaks for 2 min, a stall for 10 min. */
export const SHORT_BENCH_MS = 2 * 60_000;
export const STALL_BENCH_MS = 10 * 60_000;
export const LENGTH_CUT_RESULT = "cut off by the length limit; not run; write smaller pieces (write_file append=true or edit_file)";
export const REPEATED_FAILURE_NOTE = "This exact call already failed twice; change approach.";
export const INTERRUPTED_RESULT = "interrupted by the user";
export const SKIPPED_RESULT = "not run: the turn stopped before this call";
export const DECLINED_RESULT = "The user declined this action and stopped the turn. Do not retry it.";
export const UNKNOWN_FINISH_RESULT = "not run: the answer ended without a finish reason and some tool arguments were incomplete JSON; send the calls again";
/** §15.10.2: added once as a user note when beforeRequest says `landingNote`. */
export const LANDING_NOTE = "You are close to the limit for this task. Finish now: summarise what is done, what is left, and stop calling tools.";
export const declinedWithNote = (note) => `The user declined this action and said: ${note}`;
export const repeatedWithNote = (note) => `Not run: you repeated the same call ${REPEAT_LIMIT} times. The user says: ${note}`;
export const unknownToolResult = (name, available) => `Unknown tool "${name.slice(0, 60)}". Use one of: ${available.join(", ")}.`;
/* ───────────────────────── Answer checks ───────────────────────── */
const KNOWN = [...TOOL_NAMES, "read", "write", "edit", "str_replace", "ls", "list", "glob", "list_directory", "search", "grep_search", "bash", "shell", "exec", "execute", "run_shell_command"];
const JSON_CALL = new RegExp(`\\{\\s*"name"\\s*:\\s*"(?:functions\\.)?(?:${KNOWN.join("|")})"\\s*,\\s*"arguments"`, "i");
const TAG_CALL = /<\s*\|?\s*tool_call\s*\|?\s*>/i;
/** Tool-call markup written as text (§6.4): `<tool_call>`, `<|tool_call|>`, `{"name":"<known tool>","arguments"`. */
export function hasToolMarkup(text) {
    return TAG_CALL.test(text) || JSON_CALL.test(text);
}
export function hasCodeFence(text) {
    return /(^|\n)\s*(```|~~~)/.test(text);
}
const isPlainObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
function parseArgs(args) {
    if (args.trim() === "")
        return {};
    try {
        return JSON.parse(args);
    }
    catch {
        return undefined;
    }
}
/** A15.6: every call's arguments parse as a JSON object (empty counts as `{}`). */
export function argsAreObjects(calls) {
    return calls.every((call) => isPlainObject(parseArgs(call.args)));
}
function sortKeys(value) {
    if (Array.isArray(value))
        return value.map(sortKeys);
    if (!isPlainObject(value))
        return value;
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sortKeys(value[key])]));
}
/** Tool name (coerced) + sorted-key JSON args; unparsable args are compared as written. */
export function callSignature(call) {
    const name = coerceToolName(call.name) ?? call.name.trim().toLowerCase();
    const parsed = parseArgs(call.args);
    return `${name} ${parsed === undefined ? call.args : JSON.stringify(sortKeys(parsed))}`;
}
/**
 * What the loop does with a finished answer. Empty: no text and no calls, `tool_calls` with no calls,
 * or a reasoning-only `length` stop. `length` with calls never runs them. A `[DONE]` with no finish
 * reason runs its calls only if every call's arguments parse as an object (A15.6). Markup in a text
 * answer counts only when tools were offered.
 */
export function classifyFinish(finish, toolsOffered) {
    const calls = finish.toolCalls;
    if (calls.length === 0 && (finish.text.trim() === "" || finish.reason === "tool_calls"))
        return "empty";
    if (calls.length > 0 && finish.reason === "length")
        return "length-cut";
    if (calls.length > 0 && finish.reason === "unknown" && !argsAreObjects(calls))
        return "unknown-malformed";
    if (calls.length > 0)
        return "calls";
    return toolsOffered && hasToolMarkup(finish.text) ? "markup-leak" : "text";
}
export const NO_COUNTS = new Map();
export function bump(counts, key) {
    const times = (counts.get(key) ?? 0) + 1;
    return { counts: new Map([...counts, [key, times]]), times };
}
/** A call that did not run: its result for the model. */
export const notRun = (content) => ({ content, ok: false, summary: { es: "no se ejecutó", en: "not run" } });
/** §6.4: the same call failing with the same error SAME_FAILURE_LIMIT times gets REPEATED_FAILURE_NOTE. */
export function noteRepeatedFailure(failures, call, result) {
    if (result.ok)
        return { counts: failures, result };
    const { counts, times } = bump(failures, `${callSignature(call)}\u0000${result.content}`);
    return { counts, result: times >= SAME_FAILURE_LIMIT ? { ...result, content: `${result.content}\n${REPEATED_FAILURE_NOTE}` } : result };
}
/** Adds one change to the turn's files, summing the lines of a path changed more than once. */
export function mergeFile(files, change) {
    if (!files.some((file) => file.path === change.path))
        return [...files, change];
    return files.map((file) => (file.path === change.path ? { path: file.path, added: file.added + change.added, removed: file.removed + change.removed } : file));
}
/* ───────────────────────── Privacy ───────────────────────── */
const PRIVATE = ["no", "local"];
/** §6.7 provider switch: worse when the data used to stay private (`no`, local) and no longer does. */
export function privacyWorse(from, to) {
    return PRIVATE.includes(from) && !PRIVATE.includes(to);
}
