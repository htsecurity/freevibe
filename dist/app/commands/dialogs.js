import { ui } from "../../lib/safe-text.js";
const cancelLabel = () => ui({ en: "Cancel", es: "Cancelar" });
const pickerHint = () => ui({ en: "↑↓ Enter · Esc cancel", es: "↑↓ Enter · Esc cancelar" });
/**
 * A picker with a Cancel row at the end. Enter on the first row picks it: pickers are for choosing,
 * not for confirming something that cannot be undone.
 */
export async function select(app, title, choices, body = []) {
    const back = { label: cancelLabel(), value: undefined };
    return app.screen.choose({ title, body, options: [...choices, back], initialIndex: 0, cancelValue: undefined, tone: "normal", hint: pickerHint() });
}
/**
 * A yes/no question. Cancel is preselected, so a stray Enter (type-ahead, a double press) never
 * deletes a key, undoes edits or wipes the sandbox copy: saying yes takes ↑ or the digit 1.
 */
export async function confirm(app, title, body = [], options = {}) {
    const choices = [{ label: ui({ en: "Yes", es: "Sí" }), value: true }, { label: cancelLabel(), value: false }];
    const bodyWrap = options.prose === true ? "words" : "exact";
    return app.screen.choose({ title, body, bodyWrap, options: choices, initialIndex: choices.length - 1, cancelValue: false, tone: "normal", hint: pickerHint() });
}
