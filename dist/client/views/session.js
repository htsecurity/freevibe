/**
 * Who may use which page (D13, D29, §5.5). With the app plane mounted, the canonical origin needs an app
 * session unless the owner put the gateway token in the page; any other loopback origin only keeps its
 * Chat rápido history (read-only without the token). Without a plane the page works as the old dashboard.
 */
import { hasAppSession } from "../api.js";
import { appOrigin, pageToken } from "../gateway.js";
let lastLoss;
export function isCanonicalOrigin() {
    const canonical = appOrigin();
    return canonical === undefined || canonical === window.location.origin;
}
/** True when the pages need `freevibe web` first. */
export function needsEntry() {
    return appOrigin() !== undefined && isCanonicalOrigin() && !hasAppSession() && pageToken() === undefined;
}
/** A non-canonical origin that stayed for its saved chats. */
export function isForeignOrigin() {
    return !isCanonicalOrigin();
}
export function canChat() {
    return pageToken() !== undefined || (isCanonicalOrigin() && hasAppSession());
}
export function noteLoss(reason) {
    lastLoss = reason;
}
export function lastSessionLoss() {
    return lastLoss;
}
