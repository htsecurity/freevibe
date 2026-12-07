import { ui, type SafeText } from "../../lib/safe-text.js";
import type { ChoiceOption, Screen } from "../../tui/screen.js";

/** The part of the app a picker or a yes/no question needs, so commands can be tested with fakes. */
export interface DialogApp {
  readonly screen: Pick<Screen, "choose">;
}

const cancelLabel = (): SafeText => ui({ en: "Cancel", es: "Cancelar" });
const pickerHint = (): SafeText => ui({ en: "↑↓ Enter · Esc cancel", es: "↑↓ Enter · Esc cancelar" });

/**
 * A picker with a Cancel row at the end. Enter on the first row picks it: pickers are for choosing,
 * not for confirming something that cannot be undone.
 */
export async function select<T>(app: DialogApp, title: SafeText, choices: readonly ChoiceOption<T>[], body: readonly SafeText[] = []): Promise<T | undefined> {
  const back = { label: cancelLabel(), value: undefined };
  return app.screen.choose({ title, body, options: [...choices, back], initialIndex: 0, cancelValue: undefined, tone: "normal", hint: pickerHint() });
}

/** A confirm body that is prose (wraps at spaces) rather than file names or commands (wraps exactly). */
export interface ConfirmOptions {
  readonly prose?: boolean;
}

/**
 * A yes/no question. Cancel is preselected, so a stray Enter (type-ahead, a double press) never
 * deletes a key, undoes edits or wipes the sandbox copy: saying yes takes ↑ or the digit 1.
 */
export async function confirm(app: DialogApp, title: SafeText, body: readonly SafeText[] = [], options: ConfirmOptions = {}): Promise<boolean> {
  const choices = [{ label: ui({ en: "Yes", es: "Sí" }), value: true }, { label: cancelLabel(), value: false }];
  const bodyWrap = options.prose === true ? "words" : "exact";
  return app.screen.choose({ title, body, bodyWrap, options: choices, initialIndex: choices.length - 1, cancelValue: false, tone: "normal", hint: pickerHint() });
}
