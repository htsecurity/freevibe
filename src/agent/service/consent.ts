import { isAgentRoute } from "../gateway/agent-routes.js";
import type { Provider } from "../../catalog/schema.js";
import type { Runtime } from "../../lib/runtime.js";
import type { LiveModelInfo } from "../../providers/live-catalog.js";
import type { PermissionMode } from "../types.js";

/**
 * Which confirmation a change needs (web spec §1.2 consent.ts, §8.4): the paid-model consent of a model
 * switch, the Full-mode card and the Auto-on-the-host notice. Pure: both clients render the card the
 * answer names (cards.ts), and the service performs the switch only after a confirming answer.
 */

/** Where the session's commands run. */
export type ExecutorKind = "host" | "sandbox";

export type ConsentNeed =
  /** An agent route, a free model, or one whose provider never charges: switch at once. */
  | { readonly kind: "none" }
  /** A priced paid model: the paid-model card with its price. */
  | { readonly kind: "paid"; readonly model: LiveModelInfo }
  /** Not in the live list, and its provider may charge: the unknown-price card. */
  | { readonly kind: "unknown-price"; readonly provider: Provider; readonly modelId: string }
  /** An OpenRouter market model that needs the key first: the paid-model card with "connect and activate". */
  | { readonly kind: "needs-key"; readonly model: LiveModelInfo }
  /** No provider of the catalog serves it. */
  | { readonly kind: "refused" };

/** A typed id the live list does not show: free only when the provider gives everything away. */
export function mayCharge(provider: Provider, ref: string): boolean {
  if (provider.kind === "local" || /:free$/iu.test(ref)) return false;
  return !(provider.tier === "free" && provider.freeFilter === "all");
}

/**
 * The consent switching to `ref` needs. `live` is the session's live model list; `offers` are the
 * OpenRouter market models that need a key (the picker's connect offers). A connected model wins over
 * an offer of the same ref. An unlisted model is looked up in the whole catalog, ready or not, as the
 * TUI's /roles coder switch does today (confirmPaidSwitch).
 */
export function consentFor(ref: string, live: readonly LiveModelInfo[], runtime: Pick<Runtime, "catalog">, offers: readonly LiveModelInfo[] = []): ConsentNeed {
  if (isAgentRoute(ref)) return { kind: "none" };
  const known = live.find((model) => model.ref === ref);
  if (known) return known.isFree ? { kind: "none" } : { kind: "paid", model: known };
  const offer = offers.find((model) => model.ref === ref);
  if (offer) return offer.isFree ? { kind: "none" } : { kind: "needs-key", model: offer };
  const slash = ref.indexOf("/");
  const provider = slash > 0 ? runtime.catalog.providers.find((item) => item.id === ref.slice(0, slash)) : undefined;
  if (!provider) return { kind: "refused" };
  return mayCharge(provider, ref) ? { kind: "unknown-price", provider, modelId: ref.slice(slash + 1) } : { kind: "none" };
}

/** Full needs its own confirmation only on the host, outside chat-only (no commands run there). */
export function fullConsentNeeded(executor: ExecutorKind, chatOnly: boolean): boolean {
  return executor === "host" && !chatOnly;
}

/**
 * Accept all (spec 2026-12-11): refused in a sandbox session; on the host it needs its own confirmation,
 * every time, outside chat-only, exactly where Full does.
 */
export function acceptAllConsent(executor: ExecutorKind, chatOnly: boolean): "refused" | "needed" | "none" {
  if (executor === "sandbox") return "refused";
  return fullConsentNeeded(executor, chatOnly) ? "needed" : "none";
}

/** Auto turned on outside the sandbox prints the auto-host notice, every time (not in chat-only). */
export function autoHostNoticeNeeded(mode: PermissionMode, executor: ExecutorKind, chatOnly: boolean): boolean {
  return mode === "auto" && executor === "host" && !chatOnly;
}
