import { resolveShell } from "../../agent/exec/shell.js";
import { createSandboxCommandAutoApproval } from "../../agent/permissions/policy.js";
import { isMintedExecutor } from "../../agent/sandbox/executor.js";
import { isMintedLease } from "../../agent/sandbox/probe.js";
import { costOfCall, webTools } from "../../agent/session-setup.js";
import { gatewayModelTargets } from "../../agent/session-window.js";
import { subtaskChildRunner, turnEndingAsk } from "../../agent/subtask-child.js";
import { createAskAdvisorTool } from "../../agent/tools/advisor.js";
import { createRunSubtaskTool } from "../../agent/tools/subtask.js";
import { isDocsHost } from "../../agent/tools/web-hosts.js";
export function buildExtraTools(deps, executor) {
    if (deps.chatOnly)
        return [];
    const { host, state } = deps;
    // As the TUI's: online on the host and in the sandbox with internet, refused in the sandbox without it.
    const online = deps.online;
    const hosts = { permits: (name) => isDocsHost(name) || deps.allowsWebHost(name), ask: (request) => host.askPermission(request) };
    const helpers = deps.roles.helpers();
    const emit = (event) => host.emit(event);
    const tools = [...webTools(online, hosts)];
    if (state.autoAdvisor) {
        tools.push(createAskAdvisorTool({
            transport: deps.gateway.transport,
            resolveModel: helpers.advisor,
            billing: deps.billing,
            sessionModel: deps.sessionModel,
            alternatives: () => deps.roles.loopAdvisors(deps.sessionModel()),
            onConsult: (info) => emit({ type: "advisor", model: info.model, reason: info.reason, advice: info.advice }),
        }));
    }
    if (state.autoSubtasks) {
        tools.push(createRunSubtaskTool({
            resolveModel: helpers.subtask,
            billing: deps.billing,
            sessionModel: deps.sessionModel,
            emit,
            runChild: subtaskChildRunner({
                executor,
                transport: deps.gateway.transport,
                upstream: deps.gateway.upstream,
                globalSecrets: deps.gateway.secrets(),
                lang: deps.lang,
                shell: resolveShell({ override: state.shell }),
                ...(deps.grants ? { grants: deps.grants } : {}),
                changes: deps.changes,
                ...(executor.kind === "sandbox" ? { autoApproval: createSandboxCommandAutoApproval({ isMintedExecutor, isMintedLease }) } : {}),
                bench: deps.gateway.bench,
                window: (target) => deps.window(target.model),
                freeModel: deps.freeModel,
                paidModel: deps.billing.paidModel,
                routeCandidates: (model) => gatewayModelTargets(deps.gateway, model),
                extraTools: webTools(online, hosts),
                spend: deps.spend,
                costOf: costOfCall,
                spendCheckpoint: { checkpoint: deps.spendCheckpoint, ask: turnEndingAsk((question) => host.ask(question), deps.abort) },
                askPermission: (request) => host.askPermission(request),
                onEvent: (event) => {
                    if (event.type === "request-done")
                        deps.stats.recordRequestDone(event, "subtask");
                },
            }),
        }));
    }
    return tools;
}
