/**
 * Folder cards (first run, home folder, protected folder, chat only) and the yes/cancel confirms the TUI
 * shows today, as CardSpecs (web spec §1.2, §6). The folder path and other untrusted names travel in the
 * prompt's detail, not in the card. Pure.
 */
import { fill } from "./card-spec.js";
import { COMMON_COPY, CONFIRM_COPY, FOLDER_COPY, REFUSED_FOLDER_COPY } from "./copy.js";
import { FOLDER_COPY_WEB } from "./copy-confirm.js";
const YES_CANCEL = [
    { value: "yes", label: COMMON_COPY.yes },
    { value: "cancel", label: COMMON_COPY.cancel },
];
/** A yes/cancel question with Cancel preselected, so a stray Enter never confirms (the TUI's dialogs.confirm). */
export function yesCancelCard(title, body = [], tone = "normal") {
    return { title, body, tone, options: YES_CANCEL, defaultValue: "cancel", cancelValue: "cancel", keyGuardMs: 0 };
}
/** The yes/cancel structure alone (the TUI's dialogs.confirm draws its own title and body). */
export const YES_CANCEL_CARD = yesCancelCard({ en: "Confirm", es: "Confirmar" });
/** The lines that differ by surface; everything else is the same card. */
function surfaceCopy(surface) {
    if (surface === "web")
        return { ...FOLDER_COPY_WEB, decline: FOLDER_COPY_WEB.notNow };
    return { keylessReady: FOLDER_COPY.keylessReady, keylessMayTrain: FOLDER_COPY.keylessMayTrain, noProvider: FOLDER_COPY.noProvider, localDetected: FOLDER_COPY.localDetected, decline: COMMON_COPY.quit };
}
function keylessLines(keyless, surface) {
    const copy = surfaceCopy(surface);
    const limit = keyless.hourlyLimit === undefined
        ? FOLDER_COPY.keylessFreeTier
        : fill(keyless.sharedNetwork ? FOLDER_COPY.keylessShared : FOLDER_COPY.keylessHourly, { n: keyless.hourlyLimit });
    const ready = fill(copy.keylessReady, { p: keyless.name, l: limit });
    return keyless.mayTrain ? [ready, fill(copy.keylessMayTrain, { p: keyless.name })] : [ready];
}
/** The first-run trust card (`consent/trust-folder`): trust and start, or quit (in the web panel: not now). */
export function trustFolderCard(facts, surface = "terminal") {
    const copy = surfaceCopy(surface);
    const provider = facts.keyless ? keylessLines(facts.keyless, surface) : [copy.noProvider];
    const local = facts.localSuggestion !== undefined ? [fill(copy.localDetected, { m: facts.localSuggestion })] : [];
    return {
        title: FOLDER_COPY.trustTitle,
        body: [FOLDER_COPY.trustIntro, ...provider, ...local],
        tone: "normal",
        options: [{ value: "trust", label: FOLDER_COPY.trustYes }, { value: "exit", label: copy.decline }],
        defaultValue: "trust",
        cancelValue: "exit",
        keyGuardMs: 0,
    };
}
/** The trust card of a chat-only workspace: no files, no commands; Quit preselected. */
export function chatOnlyCard(surface = "terminal") {
    return {
        title: FOLDER_COPY.trustTitle,
        body: [FOLDER_COPY.chatOnlyNote],
        tone: "normal",
        options: [{ value: "trust", label: FOLDER_COPY.chatOnlyContinue }, { value: "exit", label: surfaceCopy(surface).decline }],
        defaultValue: "exit",
        cancelValue: "exit",
        keyGuardMs: 0,
    };
}
const createOption = (label, detail) => ({
    value: "create",
    label,
    ...(detail ? { detail } : {}),
    field: { kind: "text", label: FOLDER_COPY.folderName, maxLength: 120 },
});
/** `consent/home-folder`: the agent could read and change anything in the home folder. */
export function homeFolderCard() {
    return {
        title: FOLDER_COPY.homeTitle,
        body: [FOLDER_COPY.homeBody],
        tone: "normal",
        options: [
            createOption(FOLDER_COPY.homeCreate, FOLDER_COPY.homeCreateDetail),
            { value: "stay", label: FOLDER_COPY.homeStay },
            { value: "exit", label: COMMON_COPY.quit },
        ],
        defaultValue: "create",
        cancelValue: "exit",
        keyGuardMs: 0,
    };
}
/** `consent/refused-folder`: a protected folder; the agent works only in chat-only mode there. */
export function refusedFolderCard(reason) {
    return {
        title: FOLDER_COPY.refusedTitle,
        body: [REFUSED_FOLDER_COPY[reason], FOLDER_COPY.refusedChatOnly],
        tone: "danger",
        options: [
            createOption(FOLDER_COPY.refusedCreate),
            { value: "stay", label: FOLDER_COPY.chatOnlyContinue },
            { value: "exit", label: COMMON_COPY.quit },
        ],
        defaultValue: "exit",
        cancelValue: "exit",
        keyGuardMs: 0,
    };
}
/* ───────────────────────── Confirms ───────────────────────── */
/** `confirm/token-rotate` (F11, §5.8 card.tokenRotate): IDE tools keep the old key until "Configurar" runs again. */
export const tokenRotateCard = () => yesCancelCard(CONFIRM_COPY.tokenRotateTitle, [CONFIRM_COPY.tokenRotateBody], "careful");
/** `confirm/undo`: restore the last turn's file edits (the files travel in the detail). */
export const undoCard = () => yesCancelCard(CONFIRM_COPY.undoTitle, [CONFIRM_COPY.undoBody]);
/** `confirm/undo-overwrite`: also overwrite files that changed after the turn. */
export const undoOverwriteCard = () => yesCancelCard(CONFIRM_COPY.undoOverwriteTitle);
/** `confirm/sandbox-apply` as the TUI asks today (the F5 review card replaces it in S9). */
export const sandboxApplyCard = (files) => yesCancelCard(fill(CONFIRM_COPY.sandboxApplyTitle, { n: files }));
/** `confirm/sandbox-reset`: unapplied files are lost (the first ones travel in the detail). */
export function sandboxResetCard(count) {
    const more = count.hidden > 0 ? [fill(CONFIRM_COPY.sandboxResetMore, { n: count.hidden })] : [];
    return yesCancelCard(sandboxResetTitle(count.total), [...more, ...sandboxResetNotes(count)], "careful");
}
/** "Se perderá 1 archivo" / "Se perderán {n} archivos" (both clients). */
export const sandboxResetTitle = (total) => (total === 1 ? CONFIRM_COPY.sandboxResetTitleOne : fill(CONFIRM_COPY.sandboxResetTitle, { n: total }));
/**
 * The lines under the reset list (S9a-R1-09): "apply them first" only when a file could be applied, and the
 * deletions named apart, since a deletion is never applied and that advice cannot be followed for it.
 */
export function sandboxResetNotes(count) {
    return [
        ...(count.total > count.deleted ? [CONFIRM_COPY.sandboxResetBody] : []),
        ...(count.deleted > 0 ? [fill(CONFIRM_COPY.sandboxResetDeleted, { n: count.deleted })] : []),
    ];
}
/** `confirm/provider-test`: one request per provider. */
export const providersTestCard = () => yesCancelCard(CONFIRM_COPY.providersTestTitle);
/** `confirm/plan-apply`. */
export const planApplyCard = (withBudget) => yesCancelCard(withBudget ? CONFIRM_COPY.planApplyBudgetTitle : CONFIRM_COPY.planApplyTitle);
/** `confirm/plan-apply` on the web (§8.6): includes the paid consent when the plan's coder is paid. */
export function planApplyConsentCard(withBudget, paidCoder) {
    const card = planApplyCard(withBudget);
    return paidCoder === undefined ? card : { ...card, tone: "careful", body: [fill(CONFIRM_COPY.planApplyPaidCoder, { m: paidCoder })] };
}
/** `confirm/local-setup`. */
export const localSetupCard = () => yesCancelCard(CONFIRM_COPY.localSetupTitle);
/** `confirm/key-remove`. */
export const keyRemoveCard = (provider) => yesCancelCard(fill(CONFIRM_COPY.keyRemoveTitle, { p: provider }));
/** The background gateway a configured tool needs. */
export const gatewayStartCard = () => yesCancelCard(CONFIRM_COPY.gatewayStartTitle);
