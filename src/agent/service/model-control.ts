import type { Runtime } from "../../lib/runtime.js";
import type { LiveModelInfo } from "../../providers/live-catalog.js";
import { APPLIED, type ActionResult } from "./action-result.js";
import type { CardSpec } from "./card-spec.js";
import { paidModelCard, unknownPriceCard } from "./cards.js";
import { consentFor } from "./consent.js";
import type { OpenedConsent } from "./mode-control.js";
import { paidCardFacts, unknownPriceFacts } from "./model-facts.js";
import type { ClientRef, OpenPrompt, PromptKind, PromptScope } from "./prompt-broker.js";

/**
 * The only path to switch the session's model (web spec §1.4 setModel, §8.4): free models, agent routes
 * and local models apply at once; a priced paid model needs `consent/paid-model` and an unlisted model
 * of a provider that may charge needs `consent/unknown-price` (both with Activate preselected, as in the
 * TUI); a market model whose key is missing answers `needs-key`; a model no provider serves is refused.
 * The in-process TUI draws the same cards itself before it calls (commands/model-select.ts), so its
 * switch applies at once; any other client gets the broker prompt.
 */

/** The session the model applies to (the client keeps the AgentSession today: AppController). */
export interface ModelPort {
  /** The session's model, or undefined before a session is open. */
  current(): string | undefined;
  /** The models the live list shows now. */
  live(): readonly LiveModelInfo[];
  /** Market models a provider key would unlock (OpenRouter not connected yet). */
  offers(): readonly LiveModelInfo[];
  runtime(): Pick<Runtime, "catalog">;
  /** S7 (/privado): a local model with tools is ready; absent means it cannot tell (no local-setup offer). */
  localReady?(): boolean;
  /** Switches the session; `pin` keeps it for this project (the automatic coder passes false). */
  apply(ref: string, pin: boolean): Promise<void>;
  /**
   * After a switch: a local Ollama-API model becomes config.localModel (local-models.ts rememberLocalPick).
   * True when the config changed, so the service restarts the gateway (now when idle, after the turn otherwise).
   */
  rememberLocal?(ref: string): Promise<boolean>;
}

export interface ModelControlDeps {
  readonly port: ModelPort;
  readonly scope: PromptScope;
  readonly open: (request: OpenPrompt) => OpenedConsent;
  /** Cancels the open set-model consents whose model is not `target` (broker.retarget in this scope). */
  readonly retarget: (target: string) => void;
  /** The model changed: clients refresh the status. */
  readonly changed: () => void;
  /** A confirmed consent's switch to `ref` failed: the clients are told (never an unhandled rejection). */
  readonly failed: (error: unknown, ref: string) => void;
  /**
   * S7 (§8.4 step 5): "Conectar … y activar" was confirmed for a market model whose key is missing. The
   * web mints the consentId and emits `action connect`; without it `needs-key` is answered as before.
   */
  readonly connect?: (ref: string, provider: string) => void;
}

export interface SetModelOptions {
  readonly pin?: boolean;
}

export interface ModelControl {
  setModel(ref: string, by: ClientRef, options?: SetModelOptions): Promise<ActionResult>;
  /** S8's key route consumed this model's consentId with a saved key: switch and pin, no new card. */
  applyConnected(ref: string): Promise<ActionResult>;
}

const ACTIVATE = "activate";
/** The binding action of the model consents (broker.retarget cancels them by it). */
export const SET_MODEL_ACTION = "set-model";

export function createModelControl(deps: ModelControlDeps): ModelControl {
  const { port } = deps;
  const apply = async (ref: string, pin: boolean): Promise<ActionResult> => {
    // §1.5: a consent left open for another model must not switch to it after this choice.
    deps.retarget(ref);
    await port.apply(ref, pin);
    deps.changed();
    return APPLIED;
  };
  const askConsent = (kind: PromptKind, card: CardSpec, ref: string, pin: boolean): ActionResult => {
    deps.retarget(ref);
    const opened = deps.open({ kind, scope: deps.scope, lifetime: "ui", card, binding: { action: SET_MODEL_ACTION, target: ref } });
    void opened.resolution.then(async (resolution) => {
      // The binding is checked again: only an "activate" for this very model switches.
      const confirmed = resolution.by === "client" && resolution.value === ACTIVATE && resolution.binding?.action === SET_MODEL_ACTION && resolution.binding.target === ref;
      if (!confirmed) return;
      try {
        await apply(ref, pin);
      } catch (error: unknown) {
        deps.failed(error, ref);
      }
    });
    return { status: "awaiting-consent", promptId: opened.id };
  };
  const askConnect = (ref: string, model: LiveModelInfo, connect: (ref: string, provider: string) => void): ActionResult => {
    deps.retarget(ref);
    const card = paidModelCard(paidCardFacts(port.runtime(), model, true));
    const opened = deps.open({ kind: "consent/paid-model", scope: deps.scope, lifetime: "ui", card, binding: { action: SET_MODEL_ACTION, target: ref } });
    void opened.resolution.then((resolution) => {
      const confirmed = resolution.by === "client" && resolution.value === ACTIVATE && resolution.binding?.action === SET_MODEL_ACTION && resolution.binding.target === ref;
      if (confirmed) connect(ref, model.providerId);
    });
    return { status: "awaiting-consent", promptId: opened.id };
  };
  const remote = (ref: string, pin: boolean): Promise<ActionResult> | ActionResult => {
    const runtime = port.runtime();
    const need = consentFor(ref, port.live(), runtime, port.offers());
    switch (need.kind) {
      case "none": return apply(ref, pin);
      case "paid": return askConsent("consent/paid-model", paidModelCard(paidCardFacts(runtime, need.model, false)), ref, pin);
      case "unknown-price": return askConsent("consent/unknown-price", unknownPriceCard(unknownPriceFacts(need.provider, ref)), ref, pin);
      case "needs-key": return deps.connect ? askConnect(ref, need.model, deps.connect) : { status: "needs-key", provider: need.model.providerId };
      case "refused": return { status: "refused", code: "unknown-model" };
    }
  };
  return {
    async setModel(ref, by, options = {}) {
      if (port.current() === undefined) return { status: "refused", code: "no-session" };
      const pin = options.pin ?? true;
      return by.kind === "tui" ? apply(ref, pin) : remote(ref, pin);
    },
    async applyConnected(ref) {
      if (port.current() === undefined) return { status: "refused", code: "no-session" };
      return apply(ref, true);
    },
  };
}
