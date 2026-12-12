/**
 * What a service action answers (web spec §1.4 ActionResult): applied at once, waiting for a consent the
 * broker opened (the action applies when it is confirmed, and `status` follows), refused, or (a model
 * switch) a key is needed first. `needs-key` carries no consentId yet: the connect flow that answers it
 * is S7's.
 */
export type ActionResult =
  | { readonly status: "applied" }
  | { readonly status: "awaiting-consent"; readonly promptId: string }
  | { readonly status: "refused"; readonly code: ActionRefusal }
  | { readonly status: "needs-key"; readonly provider: string };

export type ActionRefusal =
  | "consent-declined" | "no-session" | "unknown-model" | "closed"
  /** S6: another activity runs; the undo plan changed; undo is host-only; a chat-only workspace has no files. */
  | "busy" | "stale" | "unavailable" | "chat-only"
  // S7: spending, advisor and plan rules.
  | "invalid-budget" | "invalid-goal" | "not-a-prompt" | "no-advisor" | "budget" | "unknown-plan"
  // S7 review R1-04: the advisor is paid and the session may not reach paid models (spend.ts reachableModels).
  | "paid-advisor"
  // Accept all asked for in a sandbox session: it is for the host only (spec 2026-12-11).
  | "host-only";

export const APPLIED: ActionResult = { status: "applied" };
