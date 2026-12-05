import { argsAreObjects, bump, callSignature, DECLINED_RESULT, declinedWithNote, INTERRUPTED_RESULT, MALFORMED_LIMIT, mergeFile, NO_COUNTS, noteRepeatedFailure, notRun, REPEAT_LIMIT, repeatedWithNote, SKIPPED_RESULT, unknownToolResult, } from "../guards.js";
import { coerceToolName } from "./coerce.js";
import { createEditFileTool } from "./edit-file.js";
import { createGrepTool } from "./grep.js";
import { createListFilesTool } from "./list-files.js";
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
export function createToolRegistry(deps) {
    const files = { deny: deps.deny, ledger: deps.ledger, ...(deps.undo ? { undo: deps.undo } : {}) };
    const tools = [
        createReadFileTool(files),
        createWriteFileTool(files),
        createEditFileTool(files),
        createListFilesTool(files),
        createGrepTool({ ...files, ...(deps.grepTimeoutMs === undefined ? {} : { timeoutMs: deps.grepTimeoutMs }) }),
        createRunCommandTool({ grants: deps.grants, shell: deps.shell, ...(deps.autoApproval ? { autoApproval: deps.autoApproval } : {}) }),
    ];
    const offered = (compact) => (compact ? tools.filter((tool) => tool.name !== "grep") : tools);
    return {
        tools,
        defs: (compact) => offered(compact).map((tool) => (compact ? compactDef(tool.def) : tool.def)),
        find: (rawName, compact = false) => {
            const name = coerceToolName(rawName);
            return offered(compact).find((tool) => tool.name === name);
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
const refused = (name, toolKind, content, declined = false) => ({
    kind: "done",
    name,
    toolKind,
    result: { content, ok: false, summary: declined ? { es: "rechazado", en: "declined" } : { es: "no se ejecutó", en: "not run" } },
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
        return refused(tool.name, tool.kind, prepared.refusal);
    if (prepared.permission !== undefined) {
        const stop = await decide(env, tool, prepared.permission);
        if (stop !== undefined)
            return stop;
    }
    if (context.signal.aborted)
        return { kind: "interrupted", name: tool.name };
    if (notIdle(context, tool.kind))
        return refused(tool.name, tool.kind, SANDBOX_NOT_IDLE);
    const result = await tool.execute(prepared.args, context);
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
export const EMPTY_TALLY = { malformed: 0, repeats: NO_COUNTS, failures: NO_COUNTS, files: [], commandsRun: 0, toolsRan: false };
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
/** §6.4: the REPEAT_LIMIT-th identical call pauses. Unparsable calls are left to the malformed guard. */
async function checkRepeat(runner, call, tally) {
    if (!argsAreObjects([call]))
        return { tally, verdict: { kind: "run" } };
    const { counts, times } = bump(tally.repeats, callSignature(call));
    const next = { ...tally, repeats: counts };
    if (times < REPEAT_LIMIT)
        return { tally: next, verdict: { kind: "run" } };
    const answer = await runner.ask({ kind: "repeating", tool: toolName(call), times });
    if (answer.kind === "stop")
        return { tally: next, verdict: { kind: "stop" } };
    return { tally: next, verdict: answer.kind === "tell" ? { kind: "note", note: answer.note } : { kind: "run" } };
}
function afterDone(tally, outcome) {
    const diff = outcome.result.diff;
    return {
        ...tally,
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
            return strikeMalformed(failed.tally, runner.env.origin);
        }
        case "interrupted":
            await record(runner, call, notRun(INTERRUPTED_RESULT));
            return { tally, stop: { stoppedBy: "user", rest: INTERRUPTED_RESULT } };
        case "stop":
            await record(runner, call, notRun(DECLINED_RESULT), true);
            return { tally, stop: { stoppedBy: "user", rest: SKIPPED_RESULT } };
        case "done": {
            const done = noted(outcome.result);
            await record(runner, call, done.result, outcome.declined);
            const next = afterDone(done.tally, outcome);
            if (runner.env.context.signal.aborted)
                return { tally: next, stop: { stoppedBy: "user", rest: INTERRUPTED_RESULT } };
            const lost = sandboxLost(runner, outcome);
            return lost === undefined ? { tally: next } : { tally: next, stop: lost };
        }
    }
}
async function runOne(runner, call, tally) {
    runner.emit({ type: "tool-start", call, name: toolName(call) });
    const repeat = await checkRepeat(runner, call, tally);
    if (repeat.verdict.kind === "stop") {
        await record(runner, call, notRun(SKIPPED_RESULT));
        return { tally: repeat.tally, stop: { stoppedBy: runner.stopReason, rest: SKIPPED_RESULT } };
    }
    if (repeat.verdict.kind === "note") {
        await record(runner, call, notRun(repeatedWithNote(repeat.verdict.note)));
        return { tally: repeat.tally };
    }
    runner.setSink((line) => runner.emit({ type: "tool-output", callId: call.id, line }));
    try {
        return await applyOutcome(runner, call, await runToolCall(call, runner.env), repeat.tally);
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
