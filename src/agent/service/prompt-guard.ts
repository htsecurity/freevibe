/**
 * Prompt guard constants shared by the TUI and the web (web spec §1.3, §5.4 rule 6, F3). Pure. The TUI
 * imports them from here and the web's /meta sends them as `promptGuard`, so neither client keeps a copy.
 */

/** §5.2: pending type-ahead is discarded and keys are ignored this long after a permission card opens. */
export const PERMISSION_KEY_GUARD_MS = 250;
/** A key in the type-ahead composer this recently means the user is still typing when a prompt opens. */
export const TYPING_PAUSE_MS = 1_500;
/** Key guard of a permission prompt that opens mid-typing (the usual one is PERMISSION_KEY_GUARD_MS). */
export const TYPING_KEY_GUARD_MS = 1_000;
