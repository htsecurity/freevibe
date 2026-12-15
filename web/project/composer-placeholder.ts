/**
 * The project prompt's placeholder (S7-R3-06): on a phone (≤639 px, where the send button sits beside the
 * prompt) the textarea is one line of about 280 px, so it gets the short texts; wider screens keep the long
 * ones with the Enter and Esc hints.
 */
import type { MessageKey } from "../i18n-strings.js";

const PHONE_QUERY = "(max-width: 639px)";

export function placeholderKey(running: boolean, chatOnly = false, pending = false): MessageKey {
  const phone = window.matchMedia(PHONE_QUERY).matches;
  // Chat-only offers no @archivo and no / commands (S5-R4-04).
  if (chatOnly && !running) return "projChatOnlyPh";
  // A pending card owns Escape. Keep its only applicable hint on the card.
  if (running) return phone || pending ? "projQueuedPhShort" : "projQueuedPh";
  return phone ? "projPhShort" : "projPh";
}

/** Calls `changed` when the screen crosses the phone width (a rotation, a resized window). */
export function onPhoneChange(changed: () => void): void {
  window.matchMedia(PHONE_QUERY).addEventListener("change", changed);
}
