/**
 * The Conectar dialog (web spec §9.2, D19, T-KEY-PM): one masked text field per value the provider needs
 * (never `type=password` and never inside a <form>, so no password manager offers to save it; autofill
 * hints off), "Comprobar y guardar" posts the values once, and the field is emptied on every submit and
 * on close. The third rejected key closes the dialog and the page says why (the server counts them too).
 */
import { el } from "../dom.js";
import { localized, t } from "../i18n.js";
import { planePost } from "../api.js";
import { adminChecks } from "../admin-checks.js";
import { savedKeyText } from "../admin-format.js";
import { setNote } from "./confirm-flow.js";
let current;
let consentId;
let onSaved = () => undefined;
let onEnded = () => undefined;
/** Where this opening reports a dialog ended by the third rejection (the page that opened it). */
let endedHere;
/** Where this opening reports a saved key (the project page for «Conectar OpenRouter y activar»). */
let savedHere;
const dialog = () => document.getElementById("key-dialog");
const part = (id) => document.getElementById(id);
/** A text field that shows dots (`-webkit-text-security`), with every autofill and manager hint off. */
export function secretInput(id, labelledBy, masked) {
    return el("input", {
        type: "text",
        id,
        className: masked ? "text-input key-input" : "text-input",
        autocomplete: "off",
        autocapitalize: "off",
        spellcheck: "false",
        "aria-labelledby": labelledBy,
        "data-1p-ignore": "",
        "data-lpignore": "true",
        "data-form-type": "other",
    });
}
function fields(row) {
    const keyLabel = el("label", { className: "field-label", id: "kd-key-label", for: "kd-key", text: t("keyDialogKey", { p: row.name }) });
    const extra = row.extraFields.flatMap((field, index) => [
        el("label", { className: "field-label", id: `kd-extra-${index}-label`, for: `kd-extra-${index}`, text: localized(field.label) }),
        Object.assign(secretInput(`kd-extra-${index}`, `kd-extra-${index}-label`, field.secret), { name: field.name }),
    ]);
    return [keyLabel, Object.assign(secretInput("kd-key", "kd-key-label", true), { name: row.keyEnv ?? "" }), ...extra];
}
function clearFields() {
    for (const input of part("kd-fields").querySelectorAll("input"))
        input.value = "";
}
function values() {
    const inputs = [...part("kd-fields").querySelectorAll("input")];
    return Object.fromEntries(inputs.filter((input) => input.name !== "").map((input) => [input.name, input.value.trim()]));
}
function attemptsText(left) {
    if (left <= 0)
        return t("keyDialogNoMore");
    return left === 1 ? t("keyDialogAttempt") : t("keyDialogAttempts", { n: left });
}
async function submit() {
    if (current === undefined)
        return;
    const row = current;
    const body = { values: values(), ...(consentId !== undefined ? { consentId } : {}) };
    clearFields();
    const save = part("kd-save");
    save.disabled = true;
    setNote(part("kd-status"), t("keyDialogChecking"));
    setNote(part("kd-error"), undefined);
    const result = await planePost(`/app/api/providers/${row.id}/key`, body, adminChecks.keySaved);
    setNote(part("kd-status"), undefined);
    save.disabled = false;
    if (result.ok) {
        const report = savedHere ?? onSaved;
        closeKeyDialog();
        report(savedKeyText(row.name, result.data, t));
        return;
    }
    const reason = result.message !== undefined ? localized(result.message) : t("provActionFailed");
    const left = result.detail?.attemptsLeft;
    // D19: the third rejected key ends the dialog (TUI parity); the page says why.
    if (left === 0) {
        const report = endedHere ?? onEnded;
        closeKeyDialog();
        report(`${reason} ${t("keyDialogNoMore")}`);
        return;
    }
    setNote(part("kd-error"), reason, "error");
    if (typeof left === "number")
        setNote(part("kd-status"), attemptsText(left));
    if (result.status === 429)
        save.disabled = true;
    part("kd-key").focus();
}
export function openKeyDialog(row, options = {}) {
    current = row;
    consentId = options.consentId;
    endedHere = options.onEnded;
    savedHere = options.onSaved;
    part("kd-title").textContent = t("keyDialogTitle", { p: row.name });
    const link = part("kd-link");
    link.href = row.urls.keys;
    link.replaceChildren(t("keyDialogStep1", { p: row.name }), el("span", { className: "sr-only", text: ` ${t("opensNewTab")}` }));
    part("kd-fields").replaceChildren(...fields(row));
    setNote(part("kd-error"), undefined);
    setNote(part("kd-status"), undefined);
    part("kd-save").disabled = false;
    dialog().showModal();
    part("kd-key").focus();
}
export function closeKeyDialog() {
    clearFields();
    current = undefined;
    consentId = undefined;
    endedHere = undefined;
    savedHere = undefined;
    if (dialog().open)
        dialog().close();
}
export function initKeyDialog(saved, ended) {
    onSaved = saved;
    onEnded = ended;
    part("kd-save").addEventListener("click", () => void submit());
    part("kd-cancel").addEventListener("click", closeKeyDialog);
    dialog().addEventListener("close", clearFields);
    part("kd-fields").addEventListener("keydown", (event) => {
        if (event.key !== "Enter")
            return;
        event.preventDefault();
        void submit();
    });
}
