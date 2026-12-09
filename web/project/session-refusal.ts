/**
 * The sentence for a refused new, resume or continue (S6-R2-03): busy, another freevibe window has it
 * open (the terminal's sessionInOtherProcess words), gone, or the generic one. The sidebar, the
 * Conversaciones panel and the header all say the same.
 */
import type { MessageKey } from "../i18n-strings.js";

export function sessionRefusalKey(code: string | undefined): MessageKey {
  switch (code) {
    case "busy": return "sessionBusy";
    case "other-process": return "sessionOtherProcess";
    case "not-found": return "sessionNotFound";
    default: return "sessionRefused";
  }
}
