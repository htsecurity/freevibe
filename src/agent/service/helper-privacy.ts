import { AGENT_LOCAL_ROUTE, AGENT_PRIVATE_ROUTE, isLocalOllamaModel } from "../gateway/agent-routes.js";
import type { OllamaModelInfo } from "../gateway/ollama-native.js";
import { isPrivateClass } from "../guards.js";
import { modelPrivacy, refPrivacy, type ModelPrivacyOf } from "../model-privacy.js";
import type { AgentRole } from "../orchestrator/roles.js";
import { agentRoutingContext } from "../session-window.js";
import type { SubtaskRole } from "../tools/subtask.js";
import { resolveModel } from "../../gateway/targets.js";
import type { Runtime } from "../../lib/runtime.js";

/**
 * The models the helpers use (ask_advisor, run_subtask and the loop's own advisor consult) follow the
 * session's privacy choice. On a local-only session (/local, /privacidad "Usar solo Ollama": the
 * freevibe/agent-local route or a local provider's model) a helper that is not local goes through the
 * local route, so no AI request leaves this computer. On /privado (freevibe/agent-private) a helper
 * whose provider may train on or keep the data goes through the private route. The same holds by the
 * class of the session model's targets (model-privacy.ts): all local is local-only, a direct no-train
 * model or a route of only local/no-train targets is private. Derived from the session model on every
 * call, so it can never go stale.
 *
 * The replacement route must have a ready target (the embedded gateway resolves it the same way): with
 * no Cloudflare and no tool-capable local Ollama freevibe/agent-private is empty, and with a `:cloud`
 * configured local model so is freevibe/agent-local. Then the helper runs on the session model itself,
 * which keeps the session's promise and is routable, instead of failing with 503 no_providers.
 *
 * A direct local ref the embedded transport refuses (a `:cloud` id, a model without tool support) is no
 * helper either (CLOUD-LOCAL-ADVISOR): the advisor and subtasks run on the session model instead, and the
 * loop's advisor list leaves it out. Only the configured local model's probe is known here; any other
 * local model is left to the transport's own live probe, as before.
 */

export interface HelperModelDeps {
  readonly sessionModel: () => string;
  readonly runtime: () => Runtime;
  readonly resolveRole: (role: AgentRole) => string | undefined;
  /** The class of a model's targets; default: resolved from `runtime` and `localInfo`. */
  readonly privacyOf?: ModelPrivacyOf;
  /** The local model's probe: the local and private routes include it only when it can use tools. */
  readonly localInfo?: () => OllamaModelInfo | undefined;
}

/** What helperModelFor reads besides the runtime (both optional: tests and the headless path). */
export interface HelperSeams {
  readonly privacyOf?: ModelPrivacyOf;
  readonly localInfo?: OllamaModelInfo;
}

export interface HelperModels {
  readonly advisor: () => string | undefined;
  readonly subtask: (role: SubtaskRole, override?: string) => string | undefined;
  /** The loop's ordered advisor candidates, each kept within the session's promise (duplicates dropped). */
  readonly advisors: (candidates: readonly string[]) => readonly string[];
  /**
   * The /plan-uso planner (§0.2-6): the plan's own advisor candidate, else the session's advisor role,
   * kept within the session's promise like every helper.
   */
  readonly planner: (candidate: string | undefined) => string | undefined;
}

type Privacy = "local" | "private" | "any";

/** What the session model promises: everything here, no training providers, or nothing. */
function sessionPrivacy(model: string, runtime: Runtime, resolve: ModelPrivacyOf): Privacy {
  if (model === AGENT_LOCAL_ROUTE || refPrivacy(model, runtime) === "local") return "local";
  const targets = resolve(model).privacy;
  if (targets === "local") return "local";
  return model === AGENT_PRIVATE_ROUTE || (targets !== undefined && isPrivateClass(targets)) ? "private" : "any";
}

/** `route` when it resolves to a ready target, else the session model (R-1, R-2). */
function routableOr(route: string, sessionModel: string, runtime: Runtime, localInfo: OllamaModelInfo | undefined): string {
  return resolveModel(route, agentRoutingContext(runtime, localInfo)).ok ? route : sessionModel;
}

/**
 * A direct local ref the embedded transport is known to refuse (embedded.ts): not a local Ollama id (`:cloud`),
 * or the configured local model when its probe shows no tools (or there is none).
 */
function refusedLocal(helper: string, runtime: Runtime, localInfo: OllamaModelInfo | undefined): boolean {
  if (runtime.aliasesOnly === true) return false;
  const provider = runtime.catalog.providers.find(({ id, kind }) => kind === "local" && helper.startsWith(`${id}/`));
  if (provider === undefined) return false;
  const model = helper.slice(provider.id.length + 1);
  if (!isLocalOllamaModel(model)) return true;
  return model === runtime.config.localModel && localInfo?.capabilities.includes("tools") !== true;
}

/** The helper model to use, kept within what the session promises. */
export function helperModelFor(sessionModel: string, helper: string | undefined, runtime: Runtime, seams: HelperSeams = {}): string | undefined {
  if (helper === undefined) return undefined;
  if (refusedLocal(helper, runtime, seams.localInfo)) return sessionModel;
  const resolve = seams.privacyOf ?? ((model: string) => modelPrivacy(runtime, seams.localInfo, model));
  const privacy = sessionPrivacy(sessionModel, runtime, resolve);
  if (privacy === "any") return helper;
  const own = helper === AGENT_LOCAL_ROUTE ? "local" : refPrivacy(helper, runtime) ?? resolve(helper).privacy;
  if (privacy === "local") return own === "local" ? helper : routableOr(AGENT_LOCAL_ROUTE, sessionModel, runtime, seams.localInfo);
  if ((own !== undefined && isPrivateClass(own)) || helper === AGENT_PRIVATE_ROUTE) return helper;
  return routableOr(AGENT_PRIVATE_ROUTE, sessionModel, runtime, seams.localInfo);
}

const subtaskAgentRole = (role: SubtaskRole): AgentRole => (role === "review" ? "reviewer" : "worker");

export function helperModels(deps: HelperModelDeps): HelperModels {
  const within = (helper: string | undefined): string | undefined =>
    helperModelFor(deps.sessionModel(), helper, deps.runtime(), { privacyOf: deps.privacyOf, localInfo: deps.localInfo?.() });
  return {
    advisor: () => within(deps.resolveRole("advisor")),
    subtask: (role, override) => within(override ?? deps.resolveRole(subtaskAgentRole(role))),
    advisors: (candidates) => [...new Set(candidates.filter((ref) => !refusedLocal(ref, deps.runtime(), deps.localInfo?.())).flatMap((ref) => within(ref) ?? []))],
    planner: (candidate) => within(candidate ?? deps.resolveRole("advisor")),
  };
}
