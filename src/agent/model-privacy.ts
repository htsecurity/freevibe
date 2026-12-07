/**
 * The privacy class of a session model (security audit 2026-12-07 §1a): what its TARGETS promise, not
 * its name. A `provider/model` is its provider's class; a route (a catalog alias, a derived agent route
 * or the user's own) is its worst target. The fallback chain, escalation and the helpers read it, so a
 * custom route of only local or no-train providers is kept private like /local and /privado.
 */
import type { Provider } from "../catalog/schema.js";
import { candidatesForModels, LOCAL_MODEL } from "../gateway/targets.js";
import type { Runtime } from "../lib/runtime.js";
import type { PrivacyClass } from "../usage/types.js";
import { privacyOf } from "../usage/view.js";
import { isLocalOllamaModel } from "./gateway/agent-routes.js";
import type { OllamaModelInfo } from "./gateway/ollama-native.js";
import { agentRoutingContext } from "./session-window.js";

export interface ModelPrivacy {
  /** The worst class among the model's targets; undefined when it resolves to no target at all. */
  readonly privacy: PrivacyClass | undefined;
  /** True for an alias that stands for a list of targets; false for one `provider/model`. */
  readonly route: boolean;
}

export type ModelPrivacyOf = (model: string) => ModelPrivacy;

/** What the routing decisions need to know about privacy (fallback-chain.ts). */
export interface PrivacyInput {
  /** Providers of kind `local`: a model on one is pinned whatever the resolver says. */
  readonly localProviders?: ReadonlySet<string>;
  /** The class of a model's targets; absent: only the alias names and local providers pin. */
  readonly privacyOf?: ModelPrivacyOf;
}

/** Best to worst; only "stays private" (local, no) versus the rest matters to the rules (guards.ts). */
const PRIVACY_ORDER: readonly PrivacyClass[] = ["local", "no", "opt-out", "leaves-machine", "unknown", "yes"];

export function worstPrivacy(classes: readonly PrivacyClass[]): PrivacyClass | undefined {
  return classes.reduce<PrivacyClass | undefined>(
    (worst, next) => (worst === undefined || PRIVACY_ORDER.indexOf(next) > PRIVACY_ORDER.indexOf(worst) ? next : worst),
    undefined,
  );
}

/**
 * The class of one target: a cloud provider's, and for a local provider the model's OWN id (an Ollama
 * `:cloud` model leaves the machine), not the configured local model's; a route's `@local`
 * placeholder stands for the configured model.
 */
export function targetPrivacy(provider: Pick<Provider, "kind" | "privacy">, model: string, runtime: Runtime): PrivacyClass {
  if (provider.kind !== "local") return privacyOf(provider);
  const id = model === LOCAL_MODEL ? runtime.config.localModel : model;
  return id === undefined || isLocalOllamaModel(id) ? "local" : "leaves-machine";
}

/**
 * The class of a `provider/model` ref by its provider and its own model id (targetPrivacy); undefined
 * when no catalog provider matches (a route alias such as freevibe/agent).
 */
export function refPrivacy(ref: string, runtime: Runtime): PrivacyClass | undefined {
  const provider = runtime.catalog.providers.find((item) => ref.startsWith(`${item.id}/`));
  return provider ? targetPrivacy(provider, ref.slice(provider.id.length + 1), runtime) : undefined;
}

/** The class of `model`'s targets as the embedded gateway would route it (agent routes included). */
export function modelPrivacy(runtime: Runtime, localInfo: OllamaModelInfo | undefined, model: string): ModelPrivacy {
  const candidates = candidatesForModels([model], agentRoutingContext(runtime, localInfo));
  const classes = candidates.map(({ provider: id, model: target }): PrivacyClass => {
    const provider = runtime.catalog.providers.find((item) => item.id === id);
    return provider === undefined ? "unknown" : targetPrivacy(provider, target, runtime);
  });
  const only = candidates.length === 1 ? candidates[0] : undefined;
  const direct = only !== undefined && `${only.provider}/${only.model}` === model.trim();
  return { privacy: worstPrivacy(classes), route: !direct };
}

/** The gateway calls the resolver reads on every use, so a /local or /privacidad change applies at once. */
export interface PrivacyGateway {
  runtime(): Runtime;
  localInfo(): OllamaModelInfo | undefined;
}

export function gatewayPrivacyInput(gateway: PrivacyGateway): Required<PrivacyInput> {
  const runtime = gateway.runtime();
  return {
    localProviders: new Set(runtime.catalog.providers.filter(({ kind }) => kind === "local").map(({ id }) => id)),
    privacyOf: (model) => modelPrivacy(gateway.runtime(), gateway.localInfo(), model),
  };
}
