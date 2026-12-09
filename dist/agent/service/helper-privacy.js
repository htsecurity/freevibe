import { AGENT_LOCAL_ROUTE, AGENT_PRIVATE_ROUTE, isLocalOllamaModel } from "../gateway/agent-routes.js";
import { isPrivateClass } from "../guards.js";
import { modelPrivacy, refPrivacy } from "../model-privacy.js";
import { agentRoutingContext } from "../session-window.js";
import { resolveModel } from "../../gateway/targets.js";
/** What the session model promises: everything here, no training providers, or nothing. */
function sessionPrivacy(model, runtime, resolve) {
    if (model === AGENT_LOCAL_ROUTE || refPrivacy(model, runtime) === "local")
        return "local";
    const targets = resolve(model).privacy;
    if (targets === "local")
        return "local";
    return model === AGENT_PRIVATE_ROUTE || (targets !== undefined && isPrivateClass(targets)) ? "private" : "any";
}
/** `route` when it resolves to a ready target, else the session model (R-1, R-2). */
function routableOr(route, sessionModel, runtime, localInfo) {
    return resolveModel(route, agentRoutingContext(runtime, localInfo)).ok ? route : sessionModel;
}
/**
 * A direct local ref the embedded transport is known to refuse (embedded.ts): not a local Ollama id (`:cloud`),
 * or the configured local model when its probe shows no tools (or there is none).
 */
function refusedLocal(helper, runtime, localInfo) {
    if (runtime.aliasesOnly === true)
        return false;
    const provider = runtime.catalog.providers.find(({ id, kind }) => kind === "local" && helper.startsWith(`${id}/`));
    if (provider === undefined)
        return false;
    const model = helper.slice(provider.id.length + 1);
    if (!isLocalOllamaModel(model))
        return true;
    return model === runtime.config.localModel && localInfo?.capabilities.includes("tools") !== true;
}
/** The helper model to use, kept within what the session promises. */
export function helperModelFor(sessionModel, helper, runtime, seams = {}) {
    if (helper === undefined)
        return undefined;
    if (refusedLocal(helper, runtime, seams.localInfo))
        return sessionModel;
    const resolve = seams.privacyOf ?? ((model) => modelPrivacy(runtime, seams.localInfo, model));
    const privacy = sessionPrivacy(sessionModel, runtime, resolve);
    if (privacy === "any")
        return helper;
    const own = helper === AGENT_LOCAL_ROUTE ? "local" : refPrivacy(helper, runtime) ?? resolve(helper).privacy;
    if (privacy === "local")
        return own === "local" ? helper : routableOr(AGENT_LOCAL_ROUTE, sessionModel, runtime, seams.localInfo);
    if ((own !== undefined && isPrivateClass(own)) || helper === AGENT_PRIVATE_ROUTE)
        return helper;
    return routableOr(AGENT_PRIVATE_ROUTE, sessionModel, runtime, seams.localInfo);
}
const subtaskAgentRole = (role) => (role === "review" ? "reviewer" : "worker");
export function helperModels(deps) {
    const within = (helper) => helperModelFor(deps.sessionModel(), helper, deps.runtime(), { privacyOf: deps.privacyOf, localInfo: deps.localInfo?.() });
    return {
        advisor: () => within(deps.resolveRole("advisor")),
        subtask: (role, override) => within(override ?? deps.resolveRole(subtaskAgentRole(role))),
        advisors: (candidates) => [...new Set(candidates.filter((ref) => !refusedLocal(ref, deps.runtime(), deps.localInfo?.())).flatMap((ref) => within(ref) ?? []))],
        planner: (candidate) => within(candidate ?? deps.resolveRole("advisor")),
    };
}
