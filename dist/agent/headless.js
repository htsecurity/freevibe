import { markNotStarted, resolveShell } from "./exec/shell.js";
import { createAgentSession } from "./loop.js";
import { isPlainProjectTask } from "./permissions/policy.js";
import { sessionSetup, webTools } from "./session-setup.js";
import { createSpendMeter, savedCeiling } from "./spend.js";
import { DOCS_HOSTS, isDocsHost, normalizeHost } from "./tools/web-hosts.js";
/** A run stopped by --max-time or --max-requests (Codex's sandbox runner code). */
export const LIMIT_EXIT_CODE = 6;
/** For the model: why web_fetch did not reach a host (a -p run has nobody to approve it). */
export const WEB_HOST_REFUSAL = "Not fetched: freevibe -p reaches only documentation hosts unless the run was started with --allow-web (or --allow-web=<hosts> naming this one). Continue without it, or tell the user which address you need.";
/** Which hosts web_fetch reaches in a -p run; everything else goes to askPermission, which refuses it. */
function headlessWebHosts(options, ask, onBlocked) {
    if (options.allowWeb === true)
        return { permits: () => true, ask, onBlocked };
    const extra = new Set((options.allowWebHosts ?? []).map(normalizeHost));
    return { permits: (host) => isDocsHost(host) || extra.has(normalizeHost(host)), ask, onBlocked, modelNote: webFetchNote([...extra]) };
}
/** Tells the model up front which hosts this run reaches, so a routine fetch elsewhere does not end it with exit 3. */
function webFetchNote(extra) {
    const named = extra.length > 0 ? `; also exactly ${extra.join(", ")}` : "";
    return `In this run it reaches only these documentation hosts and their subdomains: ${DOCS_HOSTS.join(", ")}${named}; any other host is refused and counts as a refused action, so do not try one.`;
}
/** For the model (English, like every tool result): why a test or build did not run on the host. */
export const PROJECT_TASK_REFUSAL = "Not run: tests and builds would run the code you may have just written on the user's computer, and freevibe -p runs them only with --allow-tests or --sandbox. Continue with the permitted actions only and tell the user how to run the tests.";
function wrapHostExecutor(hostExec, allowed, onRefused) {
    return {
        ...hostExec,
        async run(request) {
            if (allowed(request.command))
                return hostExec.run(request);
            onRefused();
            return { kind: "ran", result: markNotStarted({ exitCode: null, timedOut: false, interrupted: false, output: "Headless mode requires explicit permission for this exact command.", droppedBytes: 0, ms: 0 }) };
        },
    };
}
/** The caller's signal, also aborted once `ms` pass (when given). */
function withDeadline(signal, ms) {
    const abort = new AbortController();
    let expired = false;
    const onAbort = () => abort.abort();
    if (signal?.aborted === true)
        abort.abort();
    else
        signal?.addEventListener("abort", onAbort, { once: true });
    const timer = ms === undefined ? undefined : setTimeout(() => { expired = true; abort.abort(); }, Math.max(0, ms));
    return {
        signal: abort.signal,
        expired: () => expired,
        clear: () => {
            if (timer !== undefined)
                clearTimeout(timer);
            signal?.removeEventListener("abort", onAbort);
        },
    };
}
function exitCode(summary, refused, options, deadline) {
    if (deadline.expired())
        return LIMIT_EXIT_CODE;
    if (summary.stoppedBy === "quota")
        return 4;
    if (summary.stoppedBy === "step-cap" && options.maxRequests !== undefined)
        return LIMIT_EXIT_CODE;
    if (refused)
        return 3;
    return summary.stoppedBy === "done" ? 0 : 1;
}
export async function runHeadless(options) {
    const { gateway } = options;
    const exactCommands = new Set(options.allowCommands ?? []);
    // Exact --allow-command values, plus each project task --allow-tests let through when it was asked.
    const approvedCommands = new Set(exactCommands);
    let refused = false;
    let refusedProjectTask = false;
    let windowRequested = false;
    const executor = options.executor.kind === "sandbox"
        ? options.executor
        : wrapHostExecutor(options.executor, (command) => approvedCommands.has(command), () => { refused = true; });
    const host = {
        autonomous: true,
        escalate(signal) {
            options.onEscalate?.(signal);
        },
        emit(event) {
            if (event.type === "tool-end" && event.declined)
                refused = true;
            if (event.type === "answer" && event.privacy === "local" && !windowRequested) {
                windowRequested = true;
                void gateway.refreshLocalWindow();
            }
            options.emit?.(event);
        },
        async askPermission(request) {
            if (request.kind === "web") {
                refused = true;
                return { kind: "deny", note: WEB_HOST_REFUSAL };
            }
            if (request.kind === "file" ? options.allowEdits === true : exactCommands.has(request.command))
                return { kind: "allow" };
            const projectTask = request.kind === "command" && isPlainProjectTask(request.classification);
            if (projectTask && options.allowTests === true) {
                approvedCommands.add(request.command);
                return { kind: "allow" };
            }
            refused = true;
            if (projectTask) {
                refusedProjectTask = true;
                return { kind: "deny", note: PROJECT_TASK_REFUSAL };
            }
            return { kind: "deny", note: "This action was not allowed. Continue with the permitted actions only." };
        },
        async ask() {
            return { kind: "stop" };
        },
    };
    const fallback = options.fallback;
    const stepUsd = options.maxStepUsd;
    const windowModels = options.liveModels ?? fallback?.liveModels ?? [];
    // The same setup as the app: window, prices, privacy, fallback chain, the /maxcost ceiling and web tools.
    const setup = sessionSetup({
        gateway,
        windowModels: () => windowModels,
        spend: createSpendMeter(savedCeiling(options.budgetUsd)),
        ...(stepUsd === undefined ? {} : { maxStepUsd: () => stepUsd }),
        ...(fallback === undefined ? {} : {
            fallback: {
                liveModels: () => fallback.liveModels,
                prefs: () => fallback.prefs,
                architect: () => fallback.architect,
                // Called during a turn, after `session` exists: the model may have changed (quota card «use local»).
                sessionModel: () => session.model(),
            },
        }),
    });
    const session = await createAgentSession({
        ...setup,
        executor,
        host,
        lang: options.lang,
        model: options.model,
        mode: options.executor.kind === "sandbox" ? (options.mode ?? "auto-edit") : (options.mode === "plan" ? "plan" : "ask"),
        ...(options.autoApproval ? { autoApproval: options.autoApproval } : {}),
        shell: options.shell ?? resolveShell(),
        stepCap: options.maxRequests ?? options.stepCap,
        ...(options.maxRequests === undefined ? {} : { stepCapHard: true }),
        history: options.history,
        writer: options.writer,
        extraTools: webTools(options.online ?? (() => true), headlessWebHosts(options, (request) => host.askPermission(request), () => { refused = true; })),
    });
    const deadline = withDeadline(options.signal, options.deadlineMs);
    try {
        const summary = await session.runTurn(options.prompt, deadline.signal);
        return { code: exitCode(summary, refused, options, deadline), summary, refusedProjectTask };
    }
    finally {
        deadline.clear();
        session.close();
    }
}
