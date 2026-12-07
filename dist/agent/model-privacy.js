import { candidatesForModels, LOCAL_MODEL } from "../gateway/targets.js";
import { privacyOf } from "../usage/view.js";
import { isLocalOllamaModel } from "./gateway/agent-routes.js";
import { agentRoutingContext } from "./session-window.js";
/** Best to worst; only "stays private" (local, no) versus the rest matters to the rules (guards.ts). */
const PRIVACY_ORDER = ["local", "no", "opt-out", "leaves-machine", "unknown", "yes"];
export function worstPrivacy(classes) {
    return classes.reduce((worst, next) => (worst === undefined || PRIVACY_ORDER.indexOf(next) > PRIVACY_ORDER.indexOf(worst) ? next : worst), undefined);
}
/**
 * The class of one target: a cloud provider's, and for a local provider the model's OWN id (an Ollama
 * `:cloud` model leaves the machine), not the configured local model's; a route's `@local`
 * placeholder stands for the configured model.
 */
export function targetPrivacy(provider, model, runtime) {
    if (provider.kind !== "local")
        return privacyOf(provider);
    const id = model === LOCAL_MODEL ? runtime.config.localModel : model;
    return id === undefined || isLocalOllamaModel(id) ? "local" : "leaves-machine";
}
/**
 * The class of a `provider/model` ref by its provider and its own model id (targetPrivacy); undefined
 * when no catalog provider matches (a route alias such as freevibe/agent).
 */
export function refPrivacy(ref, runtime) {
    const provider = runtime.catalog.providers.find((item) => ref.startsWith(`${item.id}/`));
    return provider ? targetPrivacy(provider, ref.slice(provider.id.length + 1), runtime) : undefined;
}
/** The class of `model`'s targets as the embedded gateway would route it (agent routes included). */
export function modelPrivacy(runtime, localInfo, model) {
    const candidates = candidatesForModels([model], agentRoutingContext(runtime, localInfo));
    const classes = candidates.map(({ provider: id, model: target }) => {
        const provider = runtime.catalog.providers.find((item) => item.id === id);
        return provider === undefined ? "unknown" : targetPrivacy(provider, target, runtime);
    });
    const only = candidates.length === 1 ? candidates[0] : undefined;
    const direct = only !== undefined && `${only.provider}/${only.model}` === model.trim();
    return { privacy: worstPrivacy(classes), route: !direct };
}
export function gatewayPrivacyInput(gateway) {
    const runtime = gateway.runtime();
    return {
        localProviders: new Set(runtime.catalog.providers.filter(({ kind }) => kind === "local").map(({ id }) => id)),
        privacyOf: (model) => modelPrivacy(gateway.runtime(), gateway.localInfo(), model),
    };
}
