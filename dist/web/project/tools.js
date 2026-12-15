import { resolveShell } from "../../agent/exec/shell.js";
import { createSandboxCommandAutoApproval } from "../../agent/permissions/policy.js";
import { isMintedExecutor } from "../../agent/sandbox/executor.js";
import { isMintedLease } from "../../agent/sandbox/probe.js";
import { gatewayCost, webTools } from "../../agent/session-setup.js";
import { gatewayModelTargets } from "../../agent/session-window.js";
import { helperTools } from "../../agent/orchestrator/helper-tools.js";
import { turnEndingAsk } from "../../agent/subtask-child.js";
import { isDocsHost } from "../../agent/tools/web-hosts.js";
export function buildExtraTools(deps, executor) {
    if (deps.chatOnly)
        return [];
    const { host, state } = deps;
    // As the TUI's: online on the host and in the sandbox with internet, refused in the sandbox without it.
    const online = deps.online;
    const hosts = { permits: (name) => isDocsHost(name) || deps.allowsWebHost(name), ask: (request) => host.askPermission(request) };
    const emit = (event) => host.emit(event);
    const tools = [...webTools(online, hosts)];
    tools.push(...helperTools({
        autoAdvisor: state.autoAdvisor,
        autoSubtasks: state.autoSubtasks,
        transport: deps.gateway.transport,
        helpers: deps.roles.helpers(),
        billing: deps.billing,
        sessionModel: deps.sessionModel,
        loopAdvisors: (coder) => deps.roles.loopAdvisors(coder),
        emit,
        // An ask_advisor consult and each request of a subtask get their own /stats row.
        onHelperRequest: (event, role) => deps.stats.recordRequestDone(event, role),
        child: {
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
            costOf: gatewayCost(deps.gateway),
            spendCheckpoint: { checkpoint: deps.spendCheckpoint, ask: turnEndingAsk((question) => host.ask(question), deps.abort) },
            askPermission: (request) => host.askPermission(request),
        },
    }));
    return tools;
}
