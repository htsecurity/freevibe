/**
 * What "allow-session" does once a prompt is answered (loop.ts onAllowSession). Defence in depth for
 * RF-1 (web spec SC-14): the answer is acted on only when the card really offered a session option
 * (prompt-rules.ts sessionOptionOffered); otherwise it counts as "allow", once.
 */
import type { PermissionMode, PermissionRequest } from "../types.js";
import type { ChangeTracker } from "./changes.js";
import type { GrantStore } from "./grants.js";
import { grantFromDecision } from "./policy.js";
import { sessionOptionOffered } from "./prompt-rules.js";

export interface SessionAnswerDeps {
  readonly mode: () => PermissionMode;
  /** "Yes for the session" on a file prompt raises ask to auto-edit. */
  readonly raiseToAutoEdit: () => void;
  readonly changes: ChangeTracker;
  readonly grants: GrantStore;
}

/**
 * What the answer did: raised the mode, accepted the risk, stored a grant, left a web host to the app's
 * HostGrants (recorded where the card is answered), or nothing beyond this once.
 */
export type SessionAnswerEffect = "mode" | "risk" | "grant" | "web-host" | "once";

export function applySessionAnswer(request: PermissionRequest, deps: SessionAnswerDeps): SessionAnswerEffect {
  if (!sessionOptionOffered(request)) return "once";
  if (request.kind === "file") {
    // Raises ask to auto-edit; it never lowers auto or full.
    if (deps.mode() !== "ask") return "once";
    deps.raiseToAutoEdit();
    return "mode";
  }
  // A web host approved for the session is recorded where the card is answered (the app's HostGrants).
  if (request.kind === "mcp") return "once";
  if (request.kind === "web") return "web-host";
  if (request.afterChanges === true) {
    // The dirty card's option 3: project tasks run unasked again for the run (changes.ts).
    deps.changes.acceptRisk();
    return "risk";
  }
  return grantFromDecision(deps.grants, request, { kind: "allow-session" }) ? "grant" : "once";
}
