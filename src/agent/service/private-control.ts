import type { ActionResult } from "./action-result.js";
import { localSetupCard } from "./cards-confirm.js";
import type { OpenedConsent } from "./mode-control.js";
import type { SetModelOptions } from "./model-control.js";
import type { ClientRef, OpenPrompt, PromptScope } from "./prompt-broker.js";

/**
 * /privado (web spec §1.4 setPrivate, P26): the session switches to the agent-private route (an agent
 * route: no price consent) and is pinned to it. When no local model with tools is ready, a web client is
 * offered `confirm/local-setup`; its "yes" sends the page to IA local (the client's step: setting up is
 * a download the user starts there). The in-process TUI asks that question in its own dialog.
 */

export const PRIVATE_ROUTE = "freevibe/agent-private";
/** The binding action of the local-setup offer. */
export const LOCAL_SETUP_ACTION = "local-setup";

export interface PrivateControlDeps {
  readonly scope: PromptScope;
  readonly setModel: (ref: string, by: ClientRef, options?: SetModelOptions) => Promise<ActionResult>;
  /** A local model with tools is ready (ModelPort.localReady; true when the port cannot tell). */
  readonly localReady: () => boolean;
  readonly open: (request: OpenPrompt) => OpenedConsent;
}

export function createPrivateControl(deps: PrivateControlDeps): { readonly setPrivate: (by: ClientRef) => Promise<ActionResult> } {
  return {
    async setPrivate(by) {
      const result = await deps.setModel(PRIVATE_ROUTE, by, { pin: true });
      if (result.status !== "applied" || by.kind === "tui" || deps.localReady()) return result;
      const opened = deps.open({ kind: "confirm/local-setup", scope: deps.scope, lifetime: "ui", card: localSetupCard(), binding: { action: LOCAL_SETUP_ACTION, target: "ollama" } });
      return { status: "awaiting-consent", promptId: opened.id };
    },
  };
}
