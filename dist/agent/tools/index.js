import { argsAreObjects, callSignature, changesState, commandText, DECLINED_RESULT, declinedWithNote, firstErrorLine, INTERRUPTED_RESULT, MALFORMED_LIMIT, mergeFile, NO_COUNTS, noteRepeatedFailure, notRun, REPEAT_LIMIT, repeatedWithNote, resultFingerprint, sameResultNote, SKIPPED_RESULT, unknownToolResult, } from "../guards.js";
import { coerceToolName } from "./coerce.js";
import { createEditFileTool } from "./edit-file.js";
import { createGrepTool } from "./grep.js";
import { createListFilesTool } from "./list-files.js";
import { createProjectMapTool } from "./repo-map.js";
import { createReadFileTool } from "./read-file.js";
import { createRunCommandTool } from "./run-command.js";
import { createWriteFileTool } from "./write-file.js";
export const SANDBOX_NOT_IDLE = "The sandbox is not idle; nothing was read or written.";
const FIRST_SENTENCE = /^[\s\S]*?[.!?](?=\s|$)/;
/** §4.1 compact profile: the description cut to its first sentence. */
export function compactDef(def) {
    const description = FIRST_SENTENCE.exec(def.function.description)?.[0] ?? def.function.description;
    return { type: def.type, function: { name: def.function.name, description, parameters: def.function.parameters } };
}
/** A write tool that notes the change before it writes: a write that fails half way may still have written. */
function notingWrites(tool, changes) {
    if (tool.kind !== "write" || changes === undefined)
        return tool;
    return { ...tool, execute: (args, context, info) => { changes.note(); return tool.execute(args, context, info); } };
}
export function createToolRegistry(deps) {
    const files = { deny: deps.deny, ledger: deps.ledger, ...(deps.undo ? { undo: deps.undo } : {}) };
    const tools = [
        createReadFileTool(files),
        createWriteFileTool(files),
        createEditFileTool(files),
        createListFilesTool(files),
        createGrepTool({ ...files, ...(deps.grepTimeoutMs === undefined ? {} : { timeoutMs: deps.grepTimeoutMs }) }),
        createRunCommandTool({ grants: deps.grants, shell: deps.shell, ...(deps.autoApproval ? { autoApproval: deps.autoApproval } : {}), ...(deps.changes ? { changes: deps.changes } : {}) }),
        createProjectMapTool(),
        ...(deps.extraTools ?? []),
    ].map((tool) => notingWrites(tool, deps.changes));
    const offered = (compact) => (compact ? tools.filter((tool) => tool.name !== "grep") : tools);
    return {
        tools,
        defs: (compact) => offered(compact).map((tool) => (compact ? compactDef(tool.def) : tool.def)),
        find: (rawName, compact = false) => {
            const coerced = coerceToolName(rawName) ?? rawName.trim().toLowerCase().replace(/^functions\./, "");
            return offered(compact).find((tool) => tool.name === coerced);
        },
    };
}
function bind(executor, live) {
    return Object.freeze({
        root: executor.root,
        executor,
        redactor: live.redactor,
        get signal() {
            return live.signal();
        },
        get mode() {
            return live.mode();
        },
        get outBudgetChars() {
            return live.outBudgetChars();
        },
        get onOutputLine() {
            return live.onOutputLine();
        },
    });
}
/**
 * The one factory for tool contexts (types.ts ToolContextBase.root). `root` is always `executor.root`;
 * an `expectedRoot` that differs throws.
 */
export function createSessionToolContext(executor, live, expectedRoot) {
    if (expectedRoot !== undefined && expectedRoot !== executor.root) {
        throw new Error(`Tool context root mismatch: the executor works in ${executor.root}, not ${expectedRoot}.`);
    }
    return executor.kind === "sandbox" ? bind(executor, live) : bind(executor, live);
}
const refused = (name, toolKind, content, declined = false, reason) => ({
    kind: "done",
    name,
    toolKind,
    result: { content, ok: false, summary: declined ? { es: "rechazado", en: "declined" } : { es: "no se ejecutó", en: "not run" }, ...(reason ? { reason } : {}) },
    ran: false,
    declined,
});
/** In a sandbox session, a file tool may touch the copy only while no container can be running. */
const notIdle = (context, kind) => context.executor.kind === "sandbox" && kind !== "command" && !context.executor.quiescent();
const failedMessage = (error) => `The tool failed: ${(error instanceof Error ? error.message : String(error)).slice(0, 300)}`;
async function decide(env, tool, request) {
    const decision = await env.askPermission(request);
    if (env.context.signal.aborted)
        return { kind: "interrupted", name: tool.name };
    if (request.kind === "mcp" && decision.kind === "allow-session")
        return { kind: "stop", name: tool.name };
    if (decision.kind === "allow-session")
        env.onAllowSession(request);
    if (decision.kind !== "deny")
        return undefined;
    const note = decision.note?.trim() ?? "";
    return note === "" ? { kind: "stop", name: tool.name } : refused(tool.name, tool.kind, declinedWithNote(note), true);
}
/** prepare (confine, deny, policy, diff), the prompt, then execute; `tool` and its args are already valid. */
async function prepareAndRun(tool, args, env) {
    const { context } = env;
    const prepared = await tool.prepare(args, context, env.origin);
    if (prepared.refusal !== undefined)
        return refused(tool.name, tool.kind, prepared.refusal, false, prepared.refusalReason);
    if (prepared.permission !== undefined) {
        const stop = await decide(env, tool, prepared.permission);
        if (stop !== undefined)
            return stop;
    }
    if (context.signal.aborted)
        return { kind: "interrupted", name: tool.name };
    if (notIdle(context, tool.kind))
        return refused(tool.name, tool.kind, SANDBOX_NOT_IDLE);
    const result = await tool.execute(prepared.args, context, { answered: prepared.permission !== undefined });
    return { kind: "done", name: tool.name, toolKind: tool.kind, result, ran: true, declined: false };
}
/**
 * Runs one tool call through the whole pipeline. Never throws: a tool or prompt that throws becomes a
 * failed result for the model, so the call still gets its tool message.
 */
export async function runToolCall(call, env) {
    const { context } = env;
    if (context.signal.aborted)
        return { kind: "interrupted", name: call.name };
    const tool = env.registry.find(call.name, env.compact);
    if (tool === undefined) {
        const available = env.registry.defs(env.compact).map((def) => def.function.name);
        return { kind: "invalid", name: call.name, content: unknownToolResult(call.name, available) };
    }
    const parsed = tool.parse(call.args);
    if (!parsed.ok)
        return { kind: "invalid", name: tool.name, content: parsed.error };
    if (notIdle(context, tool.kind))
        return refused(tool.name, tool.kind, SANDBOX_NOT_IDLE);
    try {
        return await prepareAndRun(tool, parsed.args, env);
    }
    catch (error) {
        if (context.signal.aborted)
            return { kind: "interrupted", name: tool.name };
        return { kind: "done", name: tool.name, toolKind: tool.kind, result: { content: failedMessage(error), ok: false, summary: { es: "error", en: "error" } }, ran: false, declined: false };
    }
}
const NO_REPEATS = new Map();
export const EMPTY_TALLY = { malformed: 0, repeats: NO_REPEATS, failures: NO_COUNTS, files: [], commandsRun: 0, toolsRan: false };
const toolName = (call) => coerceToolName(call.name) ?? call.name;
/** One more malformed answer; MALFORMED_LIMIT in a row stops the turn naming the provider and model. */
export function strikeMalformed(tally, origin) {
    const next = { ...tally, malformed: tally.malformed + 1 };
    if (next.malformed < MALFORMED_LIMIT)
        return { tally: next };
    return { tally: next, stop: { stoppedBy: "error", error: { kind: "malformed", provider: origin.provider, model: origin.model }, rest: SKIPPED_RESULT } };
}
async function record(runner, call, result, declined = false) {
    await runner.append({ role: "tool", callId: call.id, name: toolName(call), content: result.content });
    runner.emit({ type: "tool-end", callId: call.id, name: toolName(call), result, declined });
}
/**
 * §6.4, before a call runs: its last REPEAT_LIMIT results were the same and nothing changed, and the
 * model already had the note. An interactive user is asked; a host nobody answers runs it (the note and
 * the escalation come after the run). Unparsable calls are left to the malformed guard.
 */
async function checkRepeat(runner, call, tally) {
    if (runner.autonomous || !argsAreObjects([call]))
        return { kind: "run" };
    const entry = tally.repeats.get(callSignature(call));
    if (entry === undefined || entry.times < REPEAT_LIMIT)
        return { kind: "run" };
    const answer = await runner.ask({ kind: "repeating", tool: toolName(call), times: entry.times + 1 });
    if (answer.kind === "stop")
        return { kind: "stop" };
    return answer.kind === "tell" ? { kind: "note", note: answer.note } : { kind: "run" };
}
/** Whether a finished call changed the project: a file diff, or a successful install/build. */
const changedProject = (call, outcome) => outcome.result.diff !== undefined || (outcome.toolKind === "command" && outcome.result.ok && changesState(commandText(call)));
/** After a call: its run of identical results, and the note for the model once it reaches REPEAT_LIMIT. */
function trackRepeat(repeats, call, outcome) {
    if (changedProject(call, outcome))
        return { repeats: NO_REPEATS };
    if (!argsAreObjects([call]))
        return { repeats };
    const signature = callSignature(call);
    const fingerprint = resultFingerprint(outcome.result.content);
    const previous = repeats.get(signature);
    const times = previous?.fingerprint === fingerprint ? previous.times + 1 : 1;
    const entry = { fingerprint, times, firstLine: firstErrorLine(outcome.result.content) };
    return { repeats: new Map([...repeats, [signature, entry]]), entry };
}
/** The same result REPEAT_LIMIT times: the note; once more where nobody answers: the escalation too. */
function repeatNote(runner, call, result, entry) {
    if (entry === undefined || entry.times < REPEAT_LIMIT)
        return result;
    if (runner.autonomous && entry.times > REPEAT_LIMIT)
        runner.escalate({ reason: "repeat", tool: toolName(call), times: entry.times, detail: entry.firstLine });
    return { ...result, content: `${result.content}\n${sameResultNote(entry.firstLine)}` };
}
/** `counts` plus what one call's helper used. */
export function addHelperRequests(counts, helper) {
    const before = counts ?? { subtasks: 0, advisor: 0 };
    const requests = Math.max(0, helper.requests);
    return helper.role === "subtask" ? { ...before, subtasks: before.subtasks + requests } : { ...before, advisor: before.advisor + requests };
}
function afterDone(tally, outcome) {
    const diff = outcome.result.diff;
    const helper = outcome.result.helper;
    return {
        ...tally,
        ...(helper === undefined ? {} : { helperRequests: addHelperRequests(tally.helperRequests, helper) }),
        malformed: 0,
        files: diff === undefined ? tally.files : mergeFile(tally.files, { path: diff.path, added: diff.added, removed: diff.removed }),
        commandsRun: tally.commandsRun + (outcome.toolKind === "command" && outcome.ran ? 1 : 0),
        toolsRan: tally.toolsRan || outcome.ran,
    };
}
/** A command in a sandbox whose lease is no longer active ends the turn (§15.7); nothing falls back to the host. */
function sandboxLost(runner, outcome) {
    const executor = runner.env.context.executor;
    if (outcome.toolKind !== "command" || executor.kind !== "sandbox")
        return undefined;
    const lease = executor.lease;
    if (lease.status() === "active")
        return undefined;
    runner.emit({ type: "notice", notice: { kind: "sandbox-lost", reason: lease.lostReason() ?? "docker-error" } });
    return { stoppedBy: "sandbox-lost", rest: SKIPPED_RESULT };
}
async function applyOutcome(runner, call, outcome, tally) {
    const noted = (result) => {
        const { counts, result: withNote } = noteRepeatedFailure(tally.failures, call, result);
        return { tally: { ...tally, failures: counts }, result: withNote };
    };
    switch (outcome.kind) {
        case "invalid": {
            const failed = noted(notRun(outcome.content));
            await record(runner, call, failed.result);
            runner.observe?.({ call, result: notRun(outcome.content), repeated: false });
            return strikeMalformed(failed.tally, runner.env.origin);
        }
        case "interrupted":
            await record(runner, call, notRun(INTERRUPTED_RESULT));
            return { tally, stop: { stoppedBy: "user", rest: INTERRUPTED_RESULT } };
        case "stop":
            await record(runner, call, notRun(DECLINED_RESULT), true);
            return { tally, stop: { stoppedBy: "user", rest: SKIPPED_RESULT } };
        case "done": {
            const repeat = trackRepeat(tally.repeats, call, outcome);
            const done = noted(outcome.result);
            await record(runner, call, repeatNote(runner, call, done.result, repeat.entry), outcome.declined);
            runner.observe?.({ call, result: outcome.result, repeated: (repeat.entry?.times ?? 0) >= REPEAT_LIMIT });
            const next = afterDone({ ...done.tally, repeats: repeat.repeats }, outcome);
            if (runner.env.context.signal.aborted)
                return { tally: next, stop: { stoppedBy: "user", rest: INTERRUPTED_RESULT } };
            const lost = sandboxLost(runner, outcome);
            return lost === undefined ? { tally: next } : { tally: next, stop: lost };
        }
    }
}
async function runOne(runner, call, tally) {
    runner.emit({ type: "tool-start", call, name: toolName(call) });
    const verdict = await checkRepeat(runner, call, tally);
    if (verdict.kind === "stop") {
        await record(runner, call, notRun(SKIPPED_RESULT));
        return { tally, stop: { stoppedBy: runner.stopReason, rest: SKIPPED_RESULT } };
    }
    if (verdict.kind === "note") {
        const result = notRun(repeatedWithNote(verdict.note));
        await record(runner, call, result);
        runner.observe?.({ call, result, repeated: true });
        return { tally };
    }
    runner.setSink((line) => runner.emit({ type: "tool-output", callId: call.id, line }));
    try {
        return await applyOutcome(runner, call, await runToolCall(call, runner.env), tally);
    }
    finally {
        runner.setSink(undefined);
    }
}
/** Runs the calls one at a time, in order, until one ends the turn (§2.7 step 8). */
export async function runCalls(calls, runner, tally) {
    let current = tally;
    for (const call of calls) {
        const done = await runOne(runner, call, current);
        if (done.stop !== undefined)
            return done;
        current = done.tally;
    }
    return { tally: current };
}
/** Calls that are never run (length cut, A15.6): every id still gets `content`. */
export async function answerUnrun(calls, runner, content) {
    for (const call of calls) {
        runner.emit({ type: "tool-start", call, name: toolName(call) });
        await record(runner, call, notRun(content));
    }
}
