/**
 * The extra tools of a web project's session (AppController#buildExtraTools, web spec §1.4): web search
 * and fetch (docs hosts and this session's approved hosts unasked, any other host asks), the advisor and
 * subtasks when switched on. Every helper stays within the session's privacy (roles.ts helpers), bills the
 * project's one spend meter and asks through the service: a subtask child gets the service's permission
 * prompt, the session's grants and the one ChangeTracker, so it can never run what its parent could not.
 * None in a chat-only workspace.
 */
import type { EmbeddedGateway } from "../../agent/gateway/embedded.js";
import { resolveShell } from "../../agent/exec/shell.js";
import type { ChangeTracker } from "../../agent/permissions/changes.js";
import type { GrantStore } from "../../agent/permissions/grants.js";
import { createSandboxCommandAutoApproval } from "../../agent/permissions/policy.js";
import { isMintedExecutor } from "../../agent/sandbox/executor.js";
import { isMintedLease } from "../../agent/sandbox/probe.js";
import type { HostExecutor, SandboxExecutor } from "../../agent/sandbox/types.js";
import { gatewayCost, webTools } from "../../agent/session-setup.js";
import { gatewayModelTargets } from "../../agent/session-window.js";
import type { Billing, SpendCheckpoint, SpendMeter } from "../../agent/spend.js";
import type { SessionStatsTracker } from "../../agent/stats.js";
import { helperTools } from "../../agent/orchestrator/helper-tools.js";
import { turnEndingAsk } from "../../agent/subtask-child.js";
import { isDocsHost } from "../../agent/tools/web-hosts.js";
import type { WebHostPolicy } from "../../agent/tools/web.js";
import type { AgentEvent, AgentHost, Tool } from "../../agent/types.js";
import type { AppState } from "../../app/app-state.js";
import type { Lang } from "../../lib/lang.js";
import type { ProjectRoles } from "./roles.js";

export interface ExtraToolDeps {
  readonly chatOnly: boolean;
  readonly gateway: EmbeddedGateway;
  readonly state: AppState;
  readonly lang: Lang;
  readonly host: AgentHost;
  readonly roles: ProjectRoles;
  readonly billing: Billing;
  readonly spend: SpendMeter;
  readonly spendCheckpoint: SpendCheckpoint;
  readonly changes: ChangeTracker;
  readonly stats: SessionStatsTracker;
  readonly grants: GrantStore | undefined;
  readonly sessionModel: () => string;
  /** A web host the session approved ("Sí para <host> durante esta sesión"). */
  readonly allowsWebHost: (host: string) => boolean;
  /** Whether web_fetch and web_search may reach the internet: false in the sandbox without internet. */
  readonly online: () => boolean;
  /** Esc: a subtask's "Parar" on the $5 card ends the whole turn. */
  readonly abort: () => void;
  readonly window: (model: string) => number | undefined;
  readonly freeModel: (model: string) => boolean;
}

export function buildExtraTools(deps: ExtraToolDeps, executor: HostExecutor | SandboxExecutor): readonly Tool<unknown>[] {
  if (deps.chatOnly) return [];
  const { host, state } = deps;
  // As the TUI's: online on the host and in the sandbox with internet, refused in the sandbox without it.
  const online = deps.online;
  const hosts: WebHostPolicy = { permits: (name) => isDocsHost(name) || deps.allowsWebHost(name), ask: (request) => host.askPermission(request) };
  const emit = (event: AgentEvent): void => host.emit(event);
  const tools: Tool<unknown>[] = [...webTools(online, hosts)];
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
