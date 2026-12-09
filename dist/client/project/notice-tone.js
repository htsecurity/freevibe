/**
 * The tone of a notice line (P72), as the TUI's noticeLines draws it (src/app/views/turn.ts): muted
 * information, amber warning, or red. Pure; the words come from the server (`text` on the frame).
 */
import { isRecord } from "./wire-check.js";
/** The agent Notice kinds (core `Notice`), for tests/web-notice-tone.test.ts. */
export const AGENT_NOTICE_KINDS = new Set([
    "no-tools-used", "suggest-model-switch", "pruned", "silent-truncation", "provider-switch", "near-quota", "chat-only", "length-cut", "retrying",
    "context-full", "waiting", "landing", "sandbox-lost", "loop-detected", "premium-window", "advisor-unavailable", "fork-tool-call", "escalated",
]);
const AGENT_INFO = new Set(["pruned", "retrying", "landing", "fork-tool-call"]);
/** Service notices that only inform (a resumed session, Full on, a restart waiting for the turn…). */
const SERVICE_INFO = new Set(["pruned", "provider-switch", "landing", "chat-only", "handoff", "full-on", "after-sandbox", "restart-pending"]);
/** An agent notice: red when the sandbox was lost; provider-switch amber only when privacy got worse. */
export function noticeTone(notice) {
    if (notice.kind === "sandbox-lost")
        return "error";
    if (notice.kind === "provider-switch")
        return notice.privacyWorse === true ? "warn" : "info";
    return typeof notice.kind === "string" && AGENT_INFO.has(notice.kind) ? "info" : "warn";
}
/** A service notice (not from the loop). */
export function serviceNoticeTone(kind) {
    return SERVICE_INFO.has(kind) ? "info" : "warn";
}
export const noticeOf = (value) => (isRecord(value) ? value : {});
