/**
 * Who may use which page (D13, D29, §5.5). With the app plane mounted, the canonical origin needs an app
 * session unless the owner put the gateway token in the page; any other loopback origin only keeps its
 * Chat rápido history (read-only without the token). Without a plane the page works as the old dashboard.
 */
import { hasAppSession } from "../api.js";
import { appOrigin, pageToken } from "../gateway.js";

export type SessionLoss = "expired" | "ended" | "logout" | undefined;
let lastLoss: SessionLoss;

export function isCanonicalOrigin(): boolean {
  const canonical = appOrigin();
  return canonical === undefined || canonical === window.location.origin;
}

/** True when the pages need `freevibe web` first. */
export function needsEntry(): boolean {
  return appOrigin() !== undefined && isCanonicalOrigin() && !hasAppSession() && pageToken() === undefined;
}

/** A non-canonical origin that stayed for its saved chats. */
export function isForeignOrigin(): boolean {
  return !isCanonicalOrigin();
}

export function canChat(): boolean {
  return pageToken() !== undefined || (isCanonicalOrigin() && hasAppSession());
}

export function noteLoss(reason: SessionLoss): void {
  lastLoss = reason;
}

export function lastSessionLoss(): SessionLoss {
  return lastLoss;
}
