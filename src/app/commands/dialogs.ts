import { YES_CANCEL_CARD } from "../../agent/service/cards.js";
import { COMMON_COPY, CONFIRM_COPY } from "../../agent/service/copy.js";
import { ui, type SafeText } from "../../lib/safe-text.js";
import { cardText } from "../views/format.js";
import type { ChoiceOption, ChoicePrompt, Screen } from "../../tui/screen.js";

/** The part of the app a picker or a yes/no question needs, so commands can be tested with fakes. */
export interface DialogApp {
  readonly screen: Pick<Screen, "choose">;
}

const cancelLabel = (): SafeText => ui(COMMON_COPY.cancel);
const pickerHint = (): SafeText => ui(CONFIRM_COPY.pickerHint);

/**
 * A picker with a Cancel row at the end. Enter on the first row picks it: pickers are for choosing,
 * not for confirming something that cannot be undone. Its body is prose and wraps at spaces.
 */
export async function select<T>(app: DialogApp, title: SafeText, choices: readonly ChoiceOption<T>[], body: readonly SafeText[] = []): Promise<T | undefined> {
  const back = { label: cancelLabel(), value: undefined };
  return app.screen.choose({ title, body, bodyWrap: "words", options: [...choices, back], initialIndex: 0, cancelValue: undefined, tone: "normal", hint: pickerHint() });
}

/** A picker with no Cancel row: Esc closes it, as on /modelo, /modo and /ajustes. Its body is prose. */
export async function pick<T>(app: DialogApp, title: SafeText, choices: readonly ChoiceOption<T>[], body: readonly SafeText[] = []): Promise<T | undefined> {
  return app.screen.choose<T | undefined>({ title, body, bodyWrap: "words", options: choices, initialIndex: 0, cancelValue: undefined, tone: "normal", hint: pickerHint() });
}

/** A picker or panel whose body is prose: it wraps between words instead of cutting them (never for commands or paths to approve). */
export function prose<T>(prompt: ChoicePrompt<T>): ChoicePrompt<T> {
  return { ...prompt, bodyWrap: "words" };
}

/** A confirm body that is prose (wraps at spaces) rather than file names or commands (wraps exactly). */
export interface ConfirmOptions {
  readonly prose?: boolean;
  /** "danger" draws the box in the error colour (Accept all's card, spec 2026-12-11). */
  readonly tone?: "normal" | "danger";
}

/**
 * A yes/no question. Cancel is preselected, so a stray Enter (type-ahead, a double press) never
 * deletes a key, undoes edits or wipes the sandbox copy: saying yes takes ↑ or the digit 1. The options,
 * default and cancel are the shared yes/cancel card's (agent/service/cards-confirm.ts, web spec D7).
 */
export async function confirm(app: DialogApp, title: SafeText, body: readonly SafeText[] = [], options: ConfirmOptions = {}): Promise<boolean> {
  const card = YES_CANCEL_CARD;
  const choices = card.options.map((option) => ({ label: cardText(option.label), value: option.value === "yes" }));
  const initialIndex = Math.max(0, card.options.findIndex((option) => option.value === card.defaultValue));
  const bodyWrap = options.prose === true ? "words" : "exact";
  return app.screen.choose({ title, body, bodyWrap, options: choices, initialIndex, cancelValue: card.cancelValue === "yes", tone: options.tone ?? "normal", hint: pickerHint() });
}
