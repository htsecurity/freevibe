/**
 * The agent loop (spec §2.7, §6, A13.6, A13.11, A15.6): one session per project, one turn per user
 * message, one request per step until the model answers without tools or a guard stops it.
 *
 * Invariants this file owns:
 * - **One ToolContext per session**, built once from the session executor by tools/index.ts
 *   `createSessionToolContext`; the executor never changes.
 * - **One send function** (`send`). It is the only code that calls the transport, and it asks
 *   `host.beforeRequest` exactly once before every send: a step's first send, the resend after a
 *   countdown or a quota wait, every §6.4 retry (empty, stream broken, stall, context overflow), the
 *   markup-leak retry and every summary. It honours allow (with the landing note), wait (abortable)
 *   and stop, and it counts every send toward the step cap, so a perpetual short 429 ends too.
 * - **AGENTS.md and the secret set come from the real project** (the sandbox executor's projectRoot,
 *   else the host executor's root), never from a sandbox copy (A13.5).
 * - **Every call id gets a tool message**, including refused, declined, skipped and interrupted calls.
 *
 * What the loop cannot know is injected: upstream attempt events (S7's tracker), benches (the embedded
 * gateway's cooldowns), each provider's privacy class, whether a local model is ready, and the window W.
 * The loop emits typed events, notices and stop reasons only; the views (S14) own every user string.
 */
import { randomUUID } from "node:crypto";
import { budgetFor, calibrationRatio, isStandardProfile, compactedHistory, detectSilentTruncation, EMPTY_CALIBRATION, estimateChars, estimateTokens, isContextOverflow, planRequest, recordUsage, shouldAutoSummarize, SUMMARY_INSTRUCTION, summaryRequestHistory, } from "./context.js";
import { FORK_ATTEMPTS, forkNotes, nextForkAction } from "./fork.js";
import { createDenyContext } from "./fs/deny.js";
import { createSecretSet } from "./fs/secret-set.js";
import { bump, classifyFinish, COUNTDOWN_MAX_MS, DEFAULT_STEP_CAP, hasCodeFence, INTERRUPTED_RESULT, LANDING_NOTE, LENGTH_CUT_RESULT, NO_COUNTS, switchWarns, SHORT_BENCH_MS, SKIPPED_RESULT, STALL_BENCH_MS, STEP_CAP_EXTENSION, UNKNOWN_FINISH_RESULT, WRAP_UP_NOTE, REPEAT_STOP_AFTER, REPEAT_WRAP_UP_NOTE, } from "./guards.js";
import { buildChatRequest, canonicalCalls, unansweredCalls, answerCalls } from "./history.js";
import { loadInstructions, projectInstructionsBlock, userInstructionsFile } from "./instructions.js";
import { TurnLoopDetector } from "./loop-detector.js";
import { createChangeTracker } from "./permissions/changes.js";
import { createGrantStore } from "./permissions/grants.js";
import { applySessionAnswer } from "./permissions/session-answer.js";
import { buildSystemPrompt, detectEnvironment } from "./prompt.js";
import { DEFAULT_MAX_STEP_USD, PAID_WINDOW_CAP } from "./session-window.js";
import { spanishAfter, spanishHistory, withReplyReminder } from "./reply-language.js";
import { acceptsSpending, addToolProgress, billAnswer, billingBlocks, createSpendMeter, isFreeRequest, reachableModels, splitRef, totalToolArgChars, UNFINISHED_ERRORS, unfinishedCounts, usageCounts, } from "./spend.js";
import { advisorBrief } from "./advisor-brief.js";
import { consultAdvisor, REFLECTION_SYSTEM } from "./tools/advisor.js";
import { createFileLedger } from "./tools/file-ledger.js";
import { addHelperRequests, answerUnrun, createSessionToolContext, createToolRegistry, EMPTY_TALLY, runCalls, strikeMalformed, } from "./tools/index.js";
import { outBudgetChars } from "./tools/truncate.js";
import { orchestrationNote as orchestrationNoteFor } from "./orchestrator/orchestration-note.js";
export const DEFAULT_MODEL = "freevibe/agent";
export const LOCAL_MODEL = "freevibe/agent-local";
export const systemClock = {
    now: () => Date.now(),
    sleep: (ms, signal) => new Promise((resolve) => {
        if (signal.aborted)
            return resolve(false);
        const timer = setTimeout(() => {
            signal.removeEventListener("abort", onAbort);
            resolve(true);
        }, Math.max(0, ms));
        const onAbort = () => {
            clearTimeout(timer);
            resolve(false);
        };
        signal.addEventListener("abort", onAbort, { once: true });
        return undefined;
    }),
};
/** One holder per state record; every update replaces the record, never changes it in place. */
function box(initial) {
    let value = initial;
    return {
        get: () => value,
        update: (patch) => {
            value = { ...value, ...patch };
        },
    };
}
function forMessage(core, extras) {
    if (!extras)
        return core;
    const { tool } = extras;
    const previous = core.registry;
    const registry = !tool ? previous : {
        tools: [...previous.tools, tool],
        defs: compact => [...previous.defs(compact), tool.def],
        find: (name, compact) => name === tool.name || name === "functions." + tool.name ? tool : previous.find(name, compact),
    };
    return { ...core, extras, registry };
}
/** Plan with the exact bytes that will be sent, without adding them to the transcript or input history. */
function transientHistory(core, history) {
    const skill = core.extras?.instruction;
    if (!skill)
        return history;
    const index = history.findLastIndex(entry => entry.role === "user");
    if (index < 0)
        return [...history, { role: "user", text: skill }];
    return history.map((entry, i) => entry.role !== "user" || i !== index ? entry : { role: "user", text: entry.text + "\n\n" + skill });
}
const end = (stoppedBy, error) => ({ kind: "end", stoppedBy, ...(error ? { error } : {}) });
const emit = (core, event) => core.host.emit(event);
const notice = (core, value) => emit(core, { type: "notice", notice: value });
const signalOf = (core) => core.state.get().signal;
/** An unattended host answers `stop` for a stuck run (§15.10.3); a person's «Parar» is the user's stop. */
const stopFor = (core) => ("unattended" in core.host && core.host.unattended === true ? "stuck" : "user");
/** Nobody answers questions mid-turn: a headless host (`autonomous`) or an unattended one. */
const isAutonomous = (core) => core.host.autonomous === true || stopFor(core) === "stuck";
async function append(core, entries) {
    core.state.update({ history: [...core.state.get().history, ...entries] });
    for (const entry of entries)
        await core.options.writer?.append(entry);
}
function sleepUntil(core, until) {
    return core.clock.sleep(Math.max(0, until - core.clock.now()), signalOf(core));
}
function benchTarget(core, target, ms, reason) {
    // One concrete model and no route: a bench has nothing to send the retry to, and would only keep it from that
    // model. A route the team-off session may hold (Privado, the local route) keeps it: it moves to the next candidate.
    if (core.options.singleModel === true && (core.options.routeCandidates?.(core.state.get().model) ?? []).length <= 1)
        return;
    if (target !== undefined)
        core.options.bench?.({ provider: target.provider, model: target.model }, ms, reason);
}
/**
 * Bills a finished answer and reports it (`request-done`, which /estadisticas counts); `promptEstimate`
 * stands in when the provider sent no usage.
 */
function billFinished(core, sent, promptEstimate) {
    const usage = sent.finish.usage;
    // Without usage the output is every character generated, reasoning included (as unfinishedCounts counts it).
    const generated = sent.finish.text.length + sent.reasoningChars + sent.finish.toolCalls.reduce((n, call) => n + call.name.length + call.args.length, 0);
    const completion = usage?.completion ?? estimateTokens(generated);
    const counts = usageCounts(usage, { promptTokens: promptEstimate, completionTokens: completion });
    emit(core, { type: "request-done", origin: sent.origin, ...counts, estimated: usage === undefined, reasoningChars: sent.reasoningChars, latencyMs: sent.latencyMs });
    // Priced by the model that served it, unless the one asked for is known to be free (spend.ts CallUsage.requested).
    billAnswer(core.billing, `${sent.origin.provider}/${sent.origin.served ?? sent.origin.model}`, counts, sent.origin.served === undefined ? undefined : sent.origin.model);
}
/**
 * A served request that broke, stalled or was aborted (Esc) was charged: bill and report it (spend.ts
 * unfinishedCounts). `promptEstimate` is the calibrated estimate: the provider's tokenizer, not chars / 4.
 */
function billUnfinished(core, sent, promptEstimate) {
    if (sent.origin === undefined || !UNFINISHED_ERRORS.has(sent.error.kind))
        return;
    const counts = unfinishedCounts(promptEstimate, sent.text.length + sent.reasoningChars + sent.toolArgChars);
    emit(core, { type: "request-done", origin: sent.origin, ...counts, estimated: true, reasoningChars: sent.reasoningChars, latencyMs: sent.latencyMs });
    billAnswer(core.billing, `${sent.origin.provider}/${sent.origin.model}`, counts);
}
/** Bills whatever the provider charged for `sent`: a finished answer, or a served request that did not finish. */
function billSent(core, sent, estimates) {
    if (sent.kind === "finish")
        billFinished(core, sent, estimates.rawEstimate);
    else if (sent.kind === "error")
        billUnfinished(core, sent, estimates.estimate);
}
/** Asks beforeRequest (when present) until it allows or stops; a wait sleeps abortably and asks again. */
async function passGate(core, turn) {
    const before = core.host.beforeRequest?.bind(core.host);
    if (before === undefined)
        return { kind: "go", landing: false };
    for (;;) {
        if (signalOf(core).aborted)
            return { kind: "stop", reason: "user" };
        const state = core.state.get();
        const decision = await before({
            step: turn.get().step,
            attemptsUsed: state.attemptsUsed,
            appRequests: state.appRequests,
            startedAt: core.startedAt,
            now: core.clock.now(),
        });
        if (decision.kind === "allow")
            return { kind: "go", landing: decision.landingNote };
        if (decision.kind === "stop")
            return { kind: "stop", reason: decision.reason };
        notice(core, { kind: "waiting", until: decision.until, reason: decision.reason });
        if (!(await sleepUntil(core, decision.until)))
            return { kind: "stop", reason: "user" };
    }
}
/** §15.10.2: the landing note is stored once and added to this request. */
async function withLanding(core, request) {
    await append(core, [{ role: "user", text: LANDING_NOTE }]);
    notice(core, { kind: "landing" });
    return { ...request, messages: [...request.messages, { role: "user", content: LANDING_NOTE }] };
}
/**
 * The requests this turn may make: the step cap, or STEP_CAP_EXTENSION × the cap when the turn may go
 * on alone (auto-edit, a sandbox, a /maxcost ceiling above $0 as the real limit). Read live: /modo and /maxcost
 * apply mid-turn. A hard cap (--max-requests) or an unattended host's cap never grows.
 */
function turnCap(core) {
    if (hardCap(core))
        return core.stepCap;
    const alone = core.state.get().mode === "auto-edit" || core.executor.kind === "sandbox" || acceptsSpending(core.billing.meter);
    return alone ? core.stepCap * STEP_CAP_EXTENSION : core.stepCap;
}
/** The cap never grows: --max-requests, an unattended host's cap, or a host nobody answers. */
function hardCap(core) {
    return core.options.stepCapHard === true || core.host.beforeRequest !== undefined || stopFor(core) === "stuck";
}
/**
 * Premium cost fix item 5: in an interactive session without a /maxcost ceiling (the ceiling rules when
 * set, $0 included), a paid request after another $5 spent asks first; anything but «Seguir» stops.
 */
async function checkpointStops(core, models) {
    const checkpoint = core.options.spendCheckpoint;
    const { meter } = core.billing;
    if (checkpoint === undefined || isAutonomous(core) || core.host.beforeRequest !== undefined)
        return false;
    if (meter.limit() !== undefined || isFreeRequest(models, core.billing))
        return false;
    const spentUsd = meter.spent();
    if (!checkpoint.due(spentUsd))
        return false;
    checkpoint.acknowledge(spentUsd);
    const answer = await core.host.ask({ kind: "spend-checkpoint", spentUsd, everyUsd: checkpoint.everyUsd });
    return answer.kind !== "continue";
}
/** The only caller of the transport (A13.6). */
async function send(core, turn, request, summary = false) {
    if (turn.get().requests >= turnCap(core) + (turn.get().wrapUp?.extra ?? 0))
        return { kind: "stopped", reason: "step-cap" };
    const models = sendable(core, turn, request.model);
    if (models.length === 0)
        return { kind: "stopped", reason: "budget" };
    if (await checkpointStops(core, models))
        return { kind: "stopped", reason: "user" };
    const gate = await passGate(core, turn);
    if (gate.kind === "stop")
        return { kind: "stopped", reason: gate.reason };
    const final = gate.landing ? await withLanding(core, request) : request;
    const extras = core.extras;
    if (extras) {
        const { instruction } = extras;
        const attached = summary || !instruction || final.messages.some(m => m.role === "user" && m.content.includes(instruction));
        if (!attached || !await extras.ready() || signalOf(core).aborted) {
            extras.receipt(false);
            return { kind: "stopped", reason: "user" };
        }
        if (!summary)
            extras.receipt(true);
    }
    turn.update({ requests: turn.get().requests + 1 });
    const { appRequests, effort } = core.state.get();
    core.state.update({ appRequests: appRequests + 1, served: undefined });
    const startedAt = core.clock.now();
    const routed = { ...final, model: routedModel(core, models, final.model), sessionId: core.sessionId };
    // Every effort is sent, medium included (R5-5): the gateway decides per provider what it becomes.
    const vision = extras?.vision;
    // Never send the screenshot to a summarizer, an automatic fallback or another model.
    if (vision && routed.model !== vision.target)
        return { kind: "stopped", reason: "user" };
    const outbound = { ...routed, effort, ...(vision && !summary ? { images: vision.images } : {}) };
    const sent = await consume(core, turn, core.options.transport.send(outbound, signalOf(core)), startedAt);
    if (core.options.nativeProject && core.options.finishSteering) {
        // Additional messages are history, never new requests. Keep the public
        // answer intact, including text on both sides of the intervention.
        const extra = await core.options.finishSteering();
        if (extra.length)
            await append(core, extra.map(update => ({ role: "user", ...update })));
    }
    return sent;
}
/* ───────────────────────── Fallback chain and escalation ───────────────────────── */
/**
 * The models of the chain this turn still wants, in order (the bare model without a route). A free
 * session with no ceiling above $0 keeps only the free links (read live: /maxcost applies mid-session).
 */
function chainRest(core, turn, model) {
    const route = core.options.route;
    if (route === undefined)
        return [model];
    const chain = route.chain(model);
    const rest = reachableModels(core.billing, model, chain.slice(Math.min(turn.get().skip, chain.length - 1)));
    return rest.length === 0 ? [model] : rest;
}
/**
 * What a request may reach: the chain's rest; once the /maxcost ceiling is reached, only its free models,
 * and nothing when the head model costs money (free models never stop; a paid fallback is dropped).
 */
function sendable(core, turn, model) {
    const rest = chainRest(core, turn, model);
    if (!billingBlocks(core.billing, rest))
        return rest;
    const free = (candidate) => isFreeRequest([candidate], core.billing);
    return rest[0] !== undefined && free(rest[0]) ? rest.filter(free) : [];
}
/**
 * Whether the next request may reach a paid model (unknown price counts as paid, like the checkpoint; a
 * gateway alias is priced by its candidates): only then does step 2 drop in cache-friendly steps; a free or
 * local request keeps the most history.
 */
function paidRequest(core, turn) {
    return !isFreeRequest(pricedModels(core, chainRest(core, turn, core.state.get().model)), core.billing);
}
/** `models` with each gateway alias of unknown price replaced by the candidates it may be served by. */
function pricedModels(core, models) {
    const candidates = core.options.routeCandidates;
    if (candidates === undefined)
        return models;
    return models.flatMap((model) => {
        if (isFreeRequest([model], core.billing))
            return [model];
        const expanded = candidates(model);
        return expanded.length === 0 ? [model] : expanded;
    });
}
/** One model is sent as itself, more as the session route. */
function routedModel(core, models, fallback) {
    const route = core.options.route;
    if (route === undefined || models.length <= 1)
        return models[0] ?? fallback;
    return route.register(models);
}
/** The rest of the chain this turn still wants, as the model to send. */
function outboundModel(core, turn, model) {
    return routedModel(core, chainRest(core, turn, model), model);
}
/** «Retry with another model»: the rest of the turn starts after the model that answered (or was tried last). */
function skipPast(core, turn, target) {
    const route = core.options.route;
    if (route === undefined)
        return;
    const chain = route.chain(core.state.get().model);
    const index = target === undefined ? -1 : chain.indexOf(`${target.provider}/${target.model}`);
    const skip = Math.max(turn.get().skip + 1, index + 1);
    turn.update({ skip: Math.min(skip, chain.length - 1) });
}
/** Switches the rest of the turn to the stronger model; false when there is none or it already happened. */
function escalate(core, turn, reason) {
    if (turn.get().escalated !== undefined)
        return false;
    const from = core.state.get().model;
    const to = core.options.escalationModel?.();
    if (to === undefined || to === "" || to === from)
        return false;
    if (reachableModels(core.billing, from, [to]).length === 0)
        return false;
    turn.update({ escalated: { from, to }, skip: 0 });
    core.state.update({ model: to });
    notice(core, { kind: "escalated", from, to, reason });
    return true;
}
/** The session model goes back to the user's choice once an escalated turn ends (unless it changed since). */
function restoreModel(core, turn) {
    const escalated = turn.get().escalated;
    if (escalated !== undefined && core.state.get().model === escalated.to)
        core.state.update({ model: escalated.from });
}
/**
 * What the user last knew served them: the last answer, else (the session's first answer) the chosen
 * model when the answer came from a later link of its fallback chain, so a fallback is never silent.
 */
function knownOrigin(core, origin) {
    const { lastOrigin, model } = core.state.get();
    if (lastOrigin !== undefined)
        return lastOrigin;
    const links = core.options.route?.chain(model).slice(1) ?? [];
    return links.includes(`${origin.provider}/${origin.model}`) ? splitRef(model) : undefined;
}
function onServed(core, turn, origin) {
    const { byProvider } = turn.get();
    turn.update({ byProvider: { ...byProvider, [origin.provider]: (byProvider[origin.provider] ?? 0) + 1 } });
    const privacy = (served) => core.options.privacyOf?.(served.provider, served.model) ?? "unknown";
    emit(core, { type: "answer", origin, privacy: privacy(origin) });
    const previous = knownOrigin(core, origin);
    // A fallback to another model of the same provider (the session route) is a switch too.
    if (previous !== undefined && (previous.provider !== origin.provider || previous.model !== origin.model)) {
        notice(core, { kind: "provider-switch", from: previous, to: origin, privacyWorse: switchWarns(privacy(previous), privacy(origin)) });
    }
    core.state.update({ lastOrigin: origin });
}
function withServed(core, origin) {
    const state = core.state.get();
    const base = origin ?? state.lastAttempt ?? { provider: "unknown", model: state.model };
    return state.served !== undefined && state.served.provider === base.provider ? { ...base, served: state.served.served } : base;
}
async function consume(core, turn, events, startedAt) {
    let origin;
    let text = "";
    let reasoningChars = 0;
    let toolChars = {};
    const failed = (error) => ({
        kind: "error", error, origin, text, reasoningChars, toolArgChars: totalToolArgChars(toolChars), latencyMs: Math.max(0, core.clock.now() - startedAt),
    });
    for await (const event of events) {
        if (event.type === "served") {
            origin = { provider: event.provider, model: event.model };
            onServed(core, turn, origin);
        }
        else if (event.type === "text") {
            text += event.text;
            emit(core, event);
        }
        else if (event.type === "reasoning") {
            reasoningChars += event.chars;
            emit(core, { type: "reasoning", chars: event.chars, ...(event.text ? { text: event.text } : {}) });
        }
        else if (event.type === "tool-progress") {
            toolChars = addToolProgress(toolChars, event);
            emit(core, event);
        }
        else if (event.type === "finish") {
            return { kind: "finish", finish: event, origin: withServed(core, origin), reasoningChars, latencyMs: Math.max(0, core.clock.now() - startedAt) };
        }
        else {
            return failed(event.error);
        }
    }
    return failed({ kind: "stream_broken", partialText: text });
}
function requestParts(core, budget) {
    const { mode, model } = core.state.get();
    const { compact } = budget;
    const freeModel = core.options.freeModel?.(model);
    const hasExtra = !compact && (core.options.extraTools?.length ?? 0) > 0 && core.options.chatOnly !== true;
    // Only the tools this session really has are named (orchestrator/orchestration-note.ts).
    const orchestrationNote = hasExtra ? orchestrationNoteFor((core.options.extraTools ?? []).map((tool) => tool.name)) : undefined;
    const system = buildSystemPrompt({
        lang: core.options.lang,
        executor: core.executor,
        mode,
        environment: core.environment,
        compact,
        standard: isStandardProfile(budget.window),
        ...(freeModel === undefined ? {} : { freeModel }),
        instructions: core.instructionsBlock,
        ...(orchestrationNote ? { orchestrationNote } : {}),
    });
    return core.options.chatOnly === true ? { system } : { system, tools: core.registry.defs(compact) };
}
/** The last user message's text: the turn's own text when the summary runs outside a turn (/compactar). */
function lastUserText(history) {
    const entry = history.findLast((item) => item.role === "user");
    return entry?.role === "user" ? entry.text : undefined;
}
/** The reply reminder buildRequest adds, so a fork's history matches the loop request's byte for byte. */
function withLoopReminder(core, turn, history) {
    const ownText = turn.get().ownText ?? lastUserText(history);
    return ownText === undefined ? history : withReplyReminder(history, { lang: core.options.lang, spanish: core.state.get().spanish, ownText });
}
/**
 * The summary's history: the stored history planned like the loop's next request (same system, tools, budget,
 * ratio and step 2 mode, so never more than about L < W; hard-pruned when that is still too big), with the
 * loop's reply reminder. The instruction is appended after planning, so the user's current request stays
 * protected as the last user message. Undefined when even hard pruning does not fit.
 */
function planSummary(core, turn, parts, budget) {
    const state = core.state.get();
    const ratio = calibrationRatio(state.calibration, state.lastOrigin?.provider ?? "");
    const input = { ...parts, history: state.history, budget, ratio, stepDrops: paidRequest(core, turn) };
    const normal = planRequest(input);
    const plan = normal.kind === "send" ? normal : planRequest({ ...input, hard: true });
    if (plan.kind !== "send")
        return undefined;
    return { history: withLoopReminder(core, turn, plan.history), ratio };
}
/** One summary attempt's request and the estimates it is billed at when the provider sends no usage. */
function summaryRequest(core, parts, plan, attempt) {
    const [, ...extra] = forkNotes(SUMMARY_INSTRUCTION, attempt);
    const history = [...summaryRequestHistory(plan.history), ...extra.map((text) => ({ role: "user", text }))];
    const sent = attempt.tools ? parts : { system: parts.system };
    const chars = estimateChars({ ...sent, history });
    return {
        request: buildChatRequest({ model: core.state.get().model, ...sent, history }),
        estimates: { rawEstimate: estimateTokens(chars), estimate: estimateTokens(chars, plan.ratio) },
    };
}
function summaryFailed(core) {
    core.state.update({ summaryFailures: core.state.get().summaryFailures + 1 });
    return { kind: "summary", ok: false };
}
/**
 * The summary's text ("" when none), trying FORK_ATTEMPTS in turn while the model answers with a tool call.
 * Unlike a wrap-up, text that comes with a call is not taken: it replaces the whole history, and a line like
 * "let me check X first" would become the session's only context.
 */
async function summaryText(core, turn, parts, plan) {
    for (const [index, attempt] of FORK_ATTEMPTS.entries()) {
        const { request, estimates } = summaryRequest(core, parts, plan, attempt);
        const sent = await send(core, turn, request, true);
        // A summary is a paid request like any other, even when it comes back empty.
        billSent(core, sent, estimates);
        if (sent.kind === "stopped")
            return end(sent.reason);
        if (sent.kind === "error")
            return sent.error.kind === "aborted" ? end("user") : "";
        const text = sent.finish.text.trim();
        if (sent.finish.toolCalls.length === 0)
            return text;
        if (!attempt.tools)
            return "";
        notice(core, { kind: "fork-tool-call", fork: "summary", action: nextForkAction(FORK_ATTEMPTS[index + 1]) });
    }
    return "";
}
/** /compactar and the automatic summary (§6.3): the loop's request plus the summary instruction, through `send`. */
async function summarize(core, turn) {
    turn.update({ summarized: true });
    const state = core.state.get();
    const budget = budgetFor(sessionWindow(core));
    const parts = requestParts(core, budget);
    const plan = planSummary(core, turn, parts, budget);
    if (plan === undefined)
        return summaryFailed(core);
    const text = await summaryText(core, turn, parts, plan);
    if (typeof text !== "string")
        return text;
    if (text === "")
        return summaryFailed(core);
    // Entries stored during the sends (the landing note) come after the summary, not before it.
    const during = core.state.get().history.slice(state.history.length);
    const compacted = compactedHistory(text);
    core.state.update({ history: [...compacted, ...during], summaryFailures: 0 });
    for (const entry of compacted)
        await core.options.writer?.append(entry);
    return { kind: "summary", ok: true };
}
/** W of the session's current model; the provider that served the last answer picks an alias's local window. */
function sessionWindow(core) {
    const { model, lastOrigin } = core.state.get();
    return core.options.window?.({ model, ...(lastOrigin === undefined ? {} : { lastProvider: lastOrigin.provider }) });
}
/** Once per session: a premium model's request (cost-sized window) passes the paid cap; its estimated cost. */
function warnPremium(core, promptTokens) {
    if (promptTokens <= PAID_WINDOW_CAP)
        return;
    const shared = core.options.premiumNotice;
    if (shared?.shown() ?? core.state.get().premiumWarned)
        return;
    const inputPer1M = core.options.premiumInputPrice?.(core.state.get().model);
    if (inputPer1M === undefined)
        return;
    shared?.markShown();
    core.state.update({ premiumWarned: true });
    const stepCapUsd = core.options.maxStepUsd?.() ?? DEFAULT_MAX_STEP_USD;
    notice(core, { kind: "premium-window", promptTokens, costUsd: (promptTokens * inputPer1M) / 1_000_000, stepCapUsd });
}
async function buildRequest(core, turn) {
    const window = sessionWindow(core);
    const budget = budgetFor(window);
    const wrapUp = turn.get().wrapUp;
    const offered = requestParts(core, budget);
    // A wrap-up sends the loop's tools too (R4-1), except its last fallback.
    const parts = wrapUp?.tools === false ? { system: offered.system } : offered;
    const state = core.state.get();
    const ratio = calibrationRatio(state.calibration, state.lastOrigin?.provider ?? "");
    const plan = planRequest({ ...parts, history: transientHistory(core, state.history), budget, ratio, hard: turn.get().hardNext, stepDrops: paidRequest(core, turn) });
    turn.update({ hardNext: false });
    if (plan.kind === "too-big") {
        notice(core, { kind: "context-full", estimate: plan.estimate, limit: plan.limit });
        return end("error");
    }
    if (plan.dropped > 0)
        notice(core, { kind: "pruned", messages: plan.dropped });
    const summaryState = { summarizedThisTurn: turn.get().summarized, failuresInRow: state.summaryFailures };
    if (!core.options.nativeProject && shouldAutoSummarize(budget, plan.estimate, summaryState)) {
        const summary = await summarize(core, turn);
        if (summary.kind === "end")
            return summary;
        if (summary.ok)
            return buildRequest(core, turn);
    }
    // After the summary decision: a request that gets summarized first is not the one that is sent.
    warnPremium(core, plan.estimate);
    const baselineTokens = estimateTokens(estimateChars({ ...parts, history: [] }));
    core.state.update({ outBudget: outBudgetChars({ windowTokens: window, baselineTokens }) });
    const { ownText } = turn.get();
    const history = ownText === undefined ? plan.history : withReplyReminder(plan.history, { lang: core.options.lang, spanish: state.spanish, ownText });
    const built = buildChatRequest({ model: state.model, system: parts.system, history, ...(parts.tools ? { tools: parts.tools } : {}) });
    const notes = (wrapUp?.notes ?? []).map((content) => ({ role: "user", content }));
    const request = notes.length > 0 ? { ...built, messages: [...built.messages, ...notes] } : built;
    // A wrap-up's tools are there for the cache only: its calls never run (wrapUpAnswer).
    const toolsOffered = wrapUp === undefined && parts.tools !== undefined && parts.tools.length > 0;
    return { kind: "request", request, rawEstimate: plan.rawEstimate, estimate: plan.estimate, toolsOffered, compact: budget.compact, ...(window === undefined ? {} : { window }), ratio };
}
const RETRY = { kind: "retry" };
const RETRY_FRESH = { kind: "retry", reset: true };
/** Attempt kinds that mean the setup is wrong (key rejected or missing, model withdrawn, request refused), not that the model failed. */
const SETUP_ATTEMPTS = new Set(["auth", "not_found", "bad_request", "no_key"]);
/**
 * Every attempt the gateway made failed on the setup (a benched `cooldown` attempt says nothing either way).
 * A retry would fail the same way and then meet the gateway's own long cooldown (15 min for auth, 1 h for not found).
 */
function setupFailed(attempts) {
    const told = attempts.filter((attempt) => attempt.kind !== "cooldown");
    return told.length > 0 && told.every((attempt) => SETUP_ATTEMPTS.has(attempt.kind));
}
/**
 * The model itself failed (spec 2026-12-11): the gateway's failures (all_failed, no_providers), a stall, a
 * broken stream, an empty or malformed answer, or a 5xx. Not `network` (freevibe's own gateway, or the local
 * "cannot use tools" refusal: another try fails the same way), a 4xx or a context overflow (the loop shrinks
 * the request), nor a 429 (onRateLimited has its own card). An all_failed whose attempts all failed on the
 * setup (an upstream 401/403/404/400) is not one either: the turn ends naming the key or the missing model.
 */
export function isModelFailure(error) {
    switch (error.kind) {
        case "all_failed":
            return !setupFailed(error.attempts);
        case "no_providers":
        case "stall":
        case "stream_broken":
        case "empty":
        case "malformed":
            return true;
        case "http":
            return error.status >= 500 && !isContextOverflow(error);
        default:
            return false;
    }
}
/**
 * no_providers with nothing set up for the session's model (an alias whose candidates are all unavailable, e.g.
 * Ollama off on Privado): a setup problem the turn's message names (/setup, /local), not a busy model.
 */
function nothingSetUp(core, error) {
    const candidates = core.options.routeCandidates;
    return error.kind === "no_providers" && candidates !== undefined && candidates(core.state.get().model).length === 0;
}
/** Single mode on a host someone answers: a model failure asks instead of ending the turn. */
function asksOnFailure(core, error) {
    return core.options.singleModel === true && !isAutonomous(core) && error !== undefined && isModelFailure(error) && !nothingSetUp(core, error);
}
/** The single model's local alternative, if any and not the failing model itself (never offered on the team's cards). */
function singleLocal(core) {
    const localModel = core.options.localModel?.();
    return localModel === undefined || localModel === "" || localModel === core.state.get().model ? {} : { localModel };
}
/**
 * `model-failed`: retry (the same model, with a fresh retry budget), or end with the error. use-local was
 * applied by the service through its model port before it answered; the loop never changes the model.
 */
async function askModelFailed(core, error) {
    const answer = await core.host.ask({ kind: "model-failed", model: core.state.get().model, error, ...singleLocal(core) });
    if (signalOf(core).aborted)
        return end("user");
    return answer.kind === "continue" || answer.kind === "use-local" ? RETRY_FRESH : end("error", error);
}
/** §6.4: one retry per kind per step; the second failure ends the turn with `error`. */
function retryOnce(core, used, kind, error, before) {
    if (used.has(kind))
        return end("error", error);
    before();
    notice(core, { kind: "retrying", reason: kind });
    return { kind: "retry", used: kind };
}
async function countdown(core, ms) {
    let left = ms;
    while (left > 0) {
        emit(core, { type: "countdown", secondsLeft: Math.ceil(left / 1000), reason: "rate_limited" });
        const step = Math.min(1000, left);
        if (!(await core.clock.sleep(step, signalOf(core))))
            return false;
        left -= step;
    }
    return true;
}
/**
 * A 429 made only of targets the gateway benched after a setup failure (a rejected key, a withdrawn model): no
 * provider limit stands behind it, so it is that setup error again, each attempt named by the failure that
 * benched it. Undefined when any attempt is a real limit or a bench for another reason.
 */
function benchedSetup(error) {
    const { attempts } = error;
    const setup = attempts.length > 0 && attempts.every((attempt) => attempt.kind === "cooldown" && attempt.reason !== undefined && SETUP_ATTEMPTS.has(attempt.reason));
    if (!setup)
        return undefined;
    return { kind: "all_failed", attempts: attempts.map((attempt) => (attempt.reason === undefined ? attempt : { ...attempt, kind: attempt.reason })) };
}
/** A single short countdown can recover from a transient 429. Repeated limits go to the quota card. */
async function onRateLimited(core, turn, error) {
    const single = core.options.singleModel === true;
    // One model benched for its setup (FR-b): the turn ends naming /claves or /modelo, never a wait for a quota.
    const setup = single ? benchedSetup(error) : undefined;
    if (setup !== undefined)
        return end("error", setup);
    const wait = error.retryAfterMs;
    if (wait !== undefined && wait <= COUNTDOWN_MAX_MS && !turn.get().waitedForLimit) {
        turn.update({ waitedForLimit: true });
        return (await countdown(core, Math.max(1000, wait))) ? RETRY : end("user");
    }
    // One model and nobody to ask: the run ends naming the model (headless exits 1), it never waits for a quota.
    if (single && isAutonomous(core))
        return end("error", error);
    const localAvailable = core.options.localAvailable?.() ?? false;
    const resetsAt = wait === undefined ? {} : { resetsAt: core.clock.now() + wait };
    const singleFacts = single ? { single: true, ...singleLocal(core) } : {};
    const answer = await core.host.ask({ kind: "quota", ...resetsAt, attempts: error.attempts, localAvailable, ...singleFacts });
    if (signalOf(core).aborted)
        return end("user");
    switch (answer.kind) {
        case "wait-until":
            notice(core, { kind: "waiting", until: answer.at, reason: "quota" });
            return (await sleepUntil(core, answer.at)) ? RETRY : end("user");
        case "use-local":
            // Single mode: the service already switched to the concrete local model; the loop only resends.
            if (!single)
                core.state.update({ model: LOCAL_MODEL });
            return RETRY;
        case "stop":
        case "tell":
            return end("quota");
        case "retry-other-model":
            skipPast(core, turn, core.state.get().lastAttempt);
            return RETRY;
        default:
            // continue, add-key (the app added a key and restarted its gateway): resend.
            return RETRY;
    }
}
async function onError(core, turn, sent, used) {
    const { error } = sent;
    const origin = sent.origin ?? core.state.get().lastAttempt;
    switch (error.kind) {
        case "aborted":
            if (sent.text.trim() !== "")
                await append(core, [{ role: "assistant", text: sent.text, toolCalls: [], origin: withServed(core, sent.origin) }]);
            return end("user");
        case "rate_limited":
            return onRateLimited(core, turn, error);
        case "stream_broken":
            return retryOnce(core, used, "stream_broken", error, () => benchTarget(core, origin, SHORT_BENCH_MS, "upstream"));
        case "stall":
            return retryOnce(core, used, "stall", error, () => benchTarget(core, core.state.get().lastAttempt ?? origin, STALL_BENCH_MS, "timeout"));
        case "http":
            if (!isContextOverflow(error)) {
                // A non-retried native turn can fail after tools and visible output.
                // Preserve the public text on reopen, with the original error status.
                if (core.options.nativeProject && sent.text.trim()) {
                    await append(core, [{ role: "assistant", text: sent.text, toolCalls: [], origin: withServed(core, sent.origin) }]);
                }
                return end("error", error);
            }
            return retryOnce(core, used, "context", error, () => turn.update({ hardNext: true }));
        default:
            return end("error", error);
    }
}
function recordAnswerUsage(core, turn, sent, built) {
    billFinished(core, sent, built.rawEstimate);
    const usage = sent.finish.usage;
    if (usage === undefined)
        return;
    const sample = { estimate: built.rawEstimate, promptTokens: usage.prompt, ratio: built.ratio, ...(built.window === undefined ? {} : { window: built.window }) };
    if (detectSilentTruncation(sample)) {
        notice(core, { kind: "silent-truncation" });
        turn.update({ hardNext: true });
    }
    const { calibration } = core.state.get();
    core.state.update({ calibration: recordUsage(calibration, { ...sample, provider: sent.origin.provider }) });
}
/** §6.4 row 1: retry once (the bench sends it down the chain); the turn's 2nd empty reply escalates. */
function onEmpty(core, turn, origin, used) {
    const empties = turn.get().empties + 1;
    turn.update({ empties });
    const bench = () => benchTarget(core, origin, SHORT_BENCH_MS, "empty");
    if (empties >= 2 && escalate(core, turn, "empty")) {
        bench();
        return RETRY;
    }
    const error = { kind: "empty", provider: origin.provider, model: origin.model };
    return retryOnce(core, used, "empty", error, bench);
}
async function judge(core, turn, sent, built, used) {
    if (sent.kind === "stopped")
        return end(sent.reason);
    if (sent.kind === "error") {
        billUnfinished(core, sent, built.estimate);
        return onError(core, turn, sent, used);
    }
    recordAnswerUsage(core, turn, sent, built);
    const { origin, finish } = sent;
    const finishKind = classifyFinish(finish, built.toolsOffered);
    const answer = { kind: "answer", finish, origin, finishKind, toolsOffered: built.toolsOffered, compact: built.compact };
    if (finishKind === "empty")
        return onEmpty(core, turn, origin, used);
    if (finishKind !== "markup-leak")
        return answer;
    const reply = await core.host.ask({ kind: "markup-leak", origin, ...(core.options.singleModel === true ? { single: true } : {}) });
    if (reply.kind === "retry-other-model") {
        benchTarget(core, origin, SHORT_BENCH_MS, "upstream");
        skipPast(core, turn, origin);
        return RETRY;
    }
    return reply.kind === "stop" ? end(stopFor(core)) : { ...answer, finishKind: "text" };
}
async function answerStep(core, turn) {
    let used = new Set();
    for (;;) {
        const built = await buildRequest(core, turn);
        if (built.kind === "end")
            return built;
        const judged = await judge(core, turn, await send(core, turn, built.request), built, used);
        // The one place a failed model asks (single mode): every path that ends the step in a model failure.
        const next = judged.kind === "end" && judged.stoppedBy === "error" && asksOnFailure(core, judged.error) ? await askModelFailed(core, judged.error) : judged;
        if (next.kind !== "retry")
            return next;
        if (next.reset === true)
            used = new Set();
        else if (next.used !== undefined)
            used = new Set([...used, next.used]);
    }
}
/* ───────────────────────── Running the calls ───────────────────────── */
function callRunner(core, turn, answer, observe) {
    // SC-14: acted on only when the card really offered the session option (session-answer.ts).
    const onAllowSession = (request) => {
        applySessionAnswer(request, {
            mode: () => core.state.get().mode,
            raiseToAutoEdit: () => core.state.update({ mode: "auto-edit" }),
            changes: core.changes,
            grants: core.grants,
        });
    };
    const env = {
        registry: core.registry,
        context: core.context,
        compact: answer.compact,
        origin: answer.origin,
        askPermission: (request) => core.host.askPermission(request),
        onAllowSession,
    };
    return {
        env,
        stopReason: stopFor(core) === "stuck" ? "stuck" : "user",
        autonomous: isAutonomous(core),
        escalate: (signal) => {
            core.host.escalate?.(signal);
            escalate(core, turn, "repeat");
        },
        emit: (event) => emit(core, event),
        ...(observe ? { observe } : {}),
        ask: (question) => core.host.ask(question),
        append: (entry) => append(core, [entry]),
        setSink: (sink) => core.state.update({ sink }),
    };
}
/** The assistant message with its canonical call ids. */
async function assistantEntry(core, answer) {
    const { finish, origin } = answer;
    const calls = canonicalCalls(finish.toolCalls, core.state.get().history);
    await append(core, [{ role: "assistant", text: finish.text, toolCalls: calls, origin, ...(finish.vendor ? { vendor: finish.vendor } : {}) }]);
    return calls;
}
async function settle(core, turn, done) {
    turn.update({ tally: done.tally });
    if (done.stop === undefined)
        return "next";
    await closeCalls(core, done.stop.rest);
    return end(done.stop.stoppedBy, done.stop.error);
}
async function textAnswer(core, turn, answer) {
    const { finish, origin } = answer;
    await assistantEntry(core, answer);
    if (answer.toolsOffered && !turn.get().tally.toolsRan && hasCodeFence(finish.text)) {
        notice(core, { kind: "no-tools-used", provider: origin.provider, ...(origin.served === undefined ? {} : { served: origin.served }) });
        const { counts, times } = bump(core.state.get().fenced, origin.served ?? `${origin.provider}/${origin.model}`);
        core.state.update({ fenced: counts });
        if (times >= 2)
            notice(core, { kind: "suggest-model-switch" });
    }
    return end("done");
}
async function processAnswer(core, turn, answer, observe) {
    if (answer.finishKind === "text")
        return textAnswer(core, turn, answer);
    const calls = await assistantEntry(core, answer);
    const runner = callRunner(core, turn, answer, observe);
    if (answer.finishKind === "calls")
        return settle(core, turn, await runCalls(calls, runner, turn.get().tally));
    if (answer.finishKind === "length-cut") {
        await answerUnrun(calls, runner, LENGTH_CUT_RESULT);
        notice(core, { kind: "length-cut", calls: calls.length });
        return "next";
    }
    await answerUnrun(calls, runner, UNKNOWN_FINISH_RESULT);
    const struck = strikeMalformed(turn.get().tally, answer.origin);
    // The 3rd malformed answer in a row: a stronger model gets the rest of the turn before giving up.
    if (struck.stop !== undefined && escalate(core, turn, "malformed"))
        return settle(core, turn, { tally: { ...struck.tally, malformed: 0 } });
    // Single mode: the 3rd malformed answer asks too; a retry gives the same model three more tries.
    if (struck.stop !== undefined && asksOnFailure(core, struck.stop.error)) {
        const next = await askModelFailed(core, struck.stop.error);
        if (next.kind === "retry")
            return settle(core, turn, { tally: { ...struck.tally, malformed: 0 } });
        return settle(core, turn, next.stoppedBy === "user" ? { ...struck, stop: { ...struck.stop, stoppedBy: "user" } } : struck);
    }
    return settle(core, turn, struck);
}
/* ───────────────────────── Turns ───────────────────────── */
/** Gives every call still without a result `content` (§2.7 step 8). */
async function closeCalls(core, content) {
    const before = core.state.get().history;
    if (unansweredCalls(before).length === 0)
        return;
    const after = answerCalls(before, content);
    const added = after.filter((entry) => !before.includes(entry));
    core.state.update({ history: after });
    for (const entry of added)
        await core.options.writer?.append(entry);
}
const newTurn = (startedAt) => ({
    step: 0,
    requests: 0,
    byProvider: {},
    hardNext: false,
    summarized: false,
    tally: EMPTY_TALLY,
    startedAt,
    skip: 0,
    empties: 0,
});
const NO_ADVICE = { tip: "" };
/** The advisors to try; a free session with no ceiling above $0 only asks free ones. */
function advisorModelsOf(core) {
    const listed = core.options.advisorModels?.();
    const single = core.options.advisorModel?.();
    const models = listed ?? (single === undefined ? [] : [single]);
    return reachableModels(core.billing, core.state.get().model, models);
}
async function consultSafely(core, turn, options) {
    // A billed consult is a request like any other: it gets its /stats row and the turn summary counts it.
    const onRequestDone = (event) => {
        core.options.onAdvisorRequest?.(event);
        const tally = turn.get().tally;
        turn.update({ tally: { ...tally, helperRequests: addHelperRequests(tally.helperRequests, { role: "advisor", requests: 1 }) } });
    };
    try {
        return await consultAdvisor({ ...options, transport: core.options.transport, signal: signalOf(core), billing: core.billing, onRequestDone });
    }
    catch (error) {
        return { ok: false, model: options.model, advice: "", failure: error instanceof Error ? error.name : "error" };
    }
}
/**
 * A3: each advisor in turn (another family, at least as good as the coder), then the main model asked
 * to reflect without tools. When no advisor answered the user is told why (`advisor unavailable (429)`).
 */
async function adviseOnLoop(core, turn, loop) {
    const models = advisorModelsOf(core);
    if (models.length === 0 || signalOf(core).aborted)
        return NO_ADVICE;
    const { ownText, tally } = turn.get();
    const brief = advisorBrief({ ...(ownText === undefined ? {} : { objective: ownText }), history: core.state.get().history, filesChanged: tally.files, loop });
    const redact = (text) => core.context.redactor.redact(text);
    const ask = { question: redact(brief.question), context: redact(brief.context) };
    let failure;
    for (const model of models) {
        const consulted = await consultSafely(core, turn, { ...ask, model });
        if (signalOf(core).aborted)
            return NO_ADVICE;
        if (consulted.ok) {
            emit(core, { type: "advisor", model: consulted.model, reason: loop.summary, advice: consulted.advice });
            return { advisorUsed: consulted.model, tip: `\nAdvisor (${consulted.model}) guidance:\n${consulted.advice}` };
        }
        failure ??= consulted.failure ?? "error";
    }
    const main = core.state.get().model;
    const reflected = await consultSafely(core, turn, { ...ask, model: outboundModel(core, turn, main), chain: chainRest(core, turn, main), system: REFLECTION_SYSTEM });
    if (signalOf(core).aborted)
        return NO_ADVICE;
    notice(core, { kind: "advisor-unavailable", reason: failure ?? "error", ...(reflected.ok ? { fallback: main } : {}) });
    return reflected.ok ? { tip: `\nReflection (${main}, no advisor answered):\n${reflected.advice}` } : NO_ADVICE;
}
/** The next request is the last one the cap allows (and not the turn's first): it wraps up instead. */
function atWrapUp(core, turn) {
    const { requests } = turn.get();
    return requests > 0 && requests >= turnCap(core) - 1;
}
/** Room for another wrap-up attempt: always under a soft cap (it may pass it), under a hard one only below it. */
function wrapUpRoom(core, turn) {
    return !hardCap(core) || turn.get().requests < turnCap(core);
}
/**
 * The wrap-up's answer, trying FORK_ATTEMPTS in turn: an answer with a tool call is never run; its text is
 * taken (the calls dropped), else the next attempt is sent while there is room, else it is returned as is.
 */
async function wrapUpAnswer(core, turn, note, index = 0) {
    const attempt = FORK_ATTEMPTS[index] ?? { firm: false, tools: false };
    turn.update({ wrapUp: { notes: forkNotes(note, attempt), tools: attempt.tools, extra: hardCap(core) ? 0 : index } });
    const answer = await answerStep(core, turn);
    if (answer.kind === "end" || answer.finish.toolCalls.length === 0 || !attempt.tools)
        return answer;
    if (answer.finish.text.trim() !== "") {
        notice(core, { kind: "fork-tool-call", fork: "wrap-up", action: "text" });
        return { ...answer, finish: { ...answer.finish, toolCalls: [] }, finishKind: "text" };
    }
    const next = wrapUpRoom(core, turn) ? FORK_ATTEMPTS[index + 1] : undefined;
    notice(core, { kind: "fork-tool-call", fork: "wrap-up", action: nextForkAction(next) });
    return next === undefined ? answer : wrapUpAnswer(core, turn, note, index + 1);
}
/**
 * The turn's last request: the loop's request (tools included, for the cache) plus `note`, so the turn ends
 * with what is done, what is left and the next step. Calls it still makes are answered as not run. Ends as `stoppedBy`.
 */
async function wrapUpStep(core, turn, note = WRAP_UP_NOTE, stoppedBy = "step-cap") {
    notice(core, { kind: "landing" });
    const answer = await wrapUpAnswer(core, turn, note);
    if (answer.kind === "end")
        return answer;
    const calls = await assistantEntry(core, answer);
    if (calls.length > 0)
        await answerUnrun(calls, callRunner(core, turn, answer), SKIPPED_RESULT);
    return end(stoppedBy);
}
/** Nobody answers and one call came back the same REPEAT_STOP_AFTER times in a row (past the escalation). */
function repeatedPastBound(core, turn) {
    if (!isAutonomous(core))
        return false;
    return [...turn.get().tally.repeats.values()].some((entry) => entry.times >= REPEAT_STOP_AFTER);
}
async function stepLoop(core, turn, detector) {
    for (;;) {
        const step = turn.get().step + 1;
        turn.update({ step });
        emit(core, { type: "step-start", step });
        if (atWrapUp(core, turn))
            return wrapUpStep(core, turn);
        const answer = await answerStep(core, turn);
        if (answer.kind === "end")
            return answer;
        const stepCalls = [];
        const after = await processAnswer(core, turn, answer, (observed) => {
            stepCalls.push(observed);
        });
        if (after !== "next")
            return after;
        if (repeatedPastBound(core, turn))
            return wrapUpStep(core, turn, REPEAT_WRAP_UP_NOTE, "stuck");
        const loop = detector.recordStep(stepCalls, answer.finish.text);
        if (loop) {
            const { advisorUsed, tip: advisorTip } = detector.triggerCount === 1 ? await adviseOnLoop(core, turn, loop) : NO_ADVICE;
            notice(core, { kind: "loop-detected", loopKind: loop.kind, summary: loop.summary, ...(advisorUsed ? { advisorUsed } : {}) });
            if (detector.triggerCount >= 2 && !escalate(core, turn, "loop")) {
                return end("stuck");
            }
            await append(core, [{
                    role: "note",
                    kind: "loop",
                    loopKind: loop.kind,
                    summary: loop.summary,
                    text: `[Loop Detector: ${loop.kind}] ${loop.summary} ${loop.suggestion}${advisorTip}`,
                }]);
        }
    }
}
function finishTurn(core, turn, finished) {
    if (finished.error !== undefined)
        emit(core, { type: "error", error: finished.error });
    const state = turn.get();
    const helpers = state.tally.helperRequests;
    const summary = {
        requests: state.requests,
        ...(helpers !== undefined && helpers.subtasks + helpers.advisor > 0 ? { helperRequests: helpers } : {}),
        byProvider: state.byProvider,
        filesChanged: state.tally.files,
        commandsRun: state.tally.commandsRun,
        ms: core.clock.now() - state.startedAt,
        stoppedBy: finished.stoppedBy,
    };
    emit(core, { type: "turn-end", summary });
    return summary;
}
/**
 * One user turn. If anything throws (a host callback, the session file), every call still gets a
 * result and `turn-end` is emitted before the error is rethrown, so the next turn sends a valid history.
 */
async function runTurnIn(core, text, signal) {
    core.state.update({ signal });
    core.options.undo?.beginTurn();
    core.state.update({ spanish: spanishAfter(core.state.get().spanish, text) });
    const turn = box({ ...newTurn(core.clock.now()), ownText: text });
    const detector = TurnLoopDetector.forTurn(text, core.state.get().history, core.state.get().detector);
    core.state.update({ detector });
    let finished;
    try {
        await append(core, [{ role: "user", text }]);
        finished = await stepLoop(core, turn, detector);
    }
    catch (error) {
        await closeCalls(core, SKIPPED_RESULT).catch(() => undefined); // history is fixed even if the file write fails again
        finishTurn(core, turn, end("error"));
        throw error;
    }
    finally {
        restoreModel(core, turn);
    }
    await closeCalls(core, finished.stoppedBy === "user" ? INTERRUPTED_RESULT : SKIPPED_RESULT);
    const summary = finishTurn(core, turn, finished);
    await core.options.writer?.recordTurn({ requests: summary.requests, byProvider: summary.byProvider, stoppedBy: summary.stoppedBy });
    return summary;
}
/* ───────────────────────── Session ───────────────────────── */
function onUpstream(core, event) {
    const state = core.state.get();
    if (event.type === "attempt")
        core.state.update({ attemptsUsed: state.attemptsUsed + 1, lastAttempt: { provider: event.provider, model: event.model } });
    if (event.type === "served-model")
        core.state.update({ served: { provider: event.provider, served: event.served } });
    emit(core, event);
}
function shellFor(options) {
    const label = options.executor.shellLabel;
    if (options.executor.kind === "sandbox")
        return { kind: "bash", label };
    return options.shell ?? { kind: guessedKind(label), label };
}
/** A host session given no shell (tests, embedders): guessed from the label, never a bash it can't be sure of (grammarShell). */
function guessedKind(label) {
    if (/pwsh|powershell/i.test(label))
        return "pwsh";
    return label === "bash" || label === "Git Bash" ? "bash" : "sh";
}
const NEVER_ABORTED = new AbortController().signal;
async function buildCore(options, projectRoot, redactor, instructions) {
    const executor = options.executor;
    const clock = options.clock ?? systemClock;
    const [deny, environment] = await Promise.all([
        createDenyContext(executor.root),
        detectEnvironment({ projectRoot, shellLabel: executor.shellLabel, now: new Date(clock.now()) }),
    ]);
    const grants = options.grants ?? createGrantStore();
    const changes = options.changes ?? createChangeTracker();
    const registry = createToolRegistry({
        deny,
        ledger: createFileLedger(),
        grants,
        changes,
        shell: shellFor(options),
        ...(options.undo ? { undo: options.undo } : {}),
        ...(options.autoApproval ? { autoApproval: options.autoApproval } : {}),
        ...(options.extraTools ? { extraTools: options.extraTools } : {}),
    });
    const state = box({
        history: options.history ?? [],
        mode: options.mode ?? "ask",
        model: options.model ?? DEFAULT_MODEL,
        effort: options.effort ?? "medium",
        calibration: EMPTY_CALIBRATION,
        summaryFailures: 0,
        spanish: spanishHistory(options.history ?? []),
        fenced: NO_COUNTS,
        attemptsUsed: 0,
        appRequests: 0,
        premiumWarned: false,
        signal: NEVER_ABORTED,
        outBudget: outBudgetChars({ windowTokens: options.window?.({ model: options.model ?? DEFAULT_MODEL }), baselineTokens: 0 }),
    });
    const live = {
        redactor,
        signal: () => state.get().signal,
        mode: () => state.get().mode,
        outBudgetChars: () => state.get().outBudget,
        onOutputLine: () => state.get().sink,
    };
    const context = createSessionToolContext(executor, live, deny.root);
    const stepCap = Math.max(1, Math.floor(options.stepCap ?? DEFAULT_STEP_CAP));
    const instructionsBlock = projectInstructionsBlock(instructions);
    const billing = { meter: options.spend ?? createSpendMeter(options.budgetUsd), ...(options.costOf ? { costOf: options.costOf } : {}), ...(options.freeModel ? { freeModel: options.freeModel } : {}), ...(options.paidModel ? { paidModel: options.paidModel } : {}) };
    const sessionId = options.sessionId ?? randomUUID();
    return { options, host: options.host, executor, clock, stepCap, startedAt: clock.now(), registry, context, environment, instructionsBlock, grants, changes, state, billing, sessionId };
}
/**
 * Opens a session: the secret set and AGENTS.md from the real project, the deny context and tools on
 * the executor's root, and the session's one ToolContext.
 */
export async function createAgentSession(options) {
    const executor = options.executor;
    if (options.host.beforeRequest !== undefined && options.upstream === undefined) {
        // RequestGate.attemptsUsed counts attempt events: without the feed a request budget could never stop.
        throw new TypeError("A host with beforeRequest needs the upstream feed (options.upstream) to count attempts.");
    }
    const projectRoot = executor.kind === "sandbox" ? executor.projectRoot : executor.root;
    const redactor = createSecretSet({ projectRoot, globalSecrets: options.globalSecrets });
    const instructions = await loadInstructions({ projectRoot, window: options.window?.({ model: options.model ?? DEFAULT_MODEL }), redactor, userFile: userInstructionsFile() });
    const core = await buildCore(options, projectRoot, redactor, instructions);
    const unsubscribe = options.upstream?.subscribe((event) => onUpstream(core, event));
    return {
        executor,
        projectRoot,
        context: core.context,
        instructions,
        redactor,
        grants: core.grants,
        changes: core.changes,
        history: () => core.state.get().history,
        mode: () => core.state.get().mode,
        setMode: (mode) => core.state.update({ mode }),
        model: () => core.state.get().model,
        setModel: (model) => core.state.update({ model }),
        effort: () => core.state.get().effort,
        setEffort: (effort) => core.state.update({ effort }),
        budget: () => core.billing.meter.limit(),
        setBudget: (usd) => core.billing.meter.setLimit(usd),
        spentUsd: () => core.billing.meter.spent(),
        async runTurn(text, signal, account, extras) {
            if (!account)
                return runTurnIn(forMessage(core, extras), text, signal);
            // A personal account is scoped to one queued turn. Keep the project's executor, transcript
            // and undo log, but never inherit model routing, helper providers or automatic approvals.
            if (options.chatOnly || options.host.beforeRequest || (account.nativeProject && executor.kind !== "host"))
                throw new Error("Project accounts require an interactive project.");
            const scoped = await buildCore({
                executor, host: core.host, lang: options.lang, globalSecrets: options.globalSecrets, ...account, changes: core.changes,
                undo: options.undo, shell: options.shell, writer: options.writer, clock: core.clock,
                history: core.state.get().history,
                singleModel: true, stepCap: Math.min(core.stepCap, 24), stepCapHard: true,
                window: () => 48_000,
            }, projectRoot, redactor, instructions);
            try {
                return await runTurnIn(forMessage(scoped, extras), text, signal);
            }
            finally {
                core.state.update({ history: scoped.state.get().history });
                // Native tools can write even when a turn is cancelled or its final reply is lost.
                if (account.nativeProject) {
                    core.changes.forgetRisk();
                    core.changes.note();
                    await core.changes.settled();
                }
            }
        },
        compact: async (signal) => {
            core.state.update({ signal });
            const result = await summarize(core, box(newTurn(core.clock.now())));
            return result.kind === "summary" && result.ok;
        },
        close: () => {
            unsubscribe?.();
            options.route?.release();
        },
    };
}
