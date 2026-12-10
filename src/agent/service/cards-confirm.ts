/**
 * Folder cards (first run, home folder, protected folder, chat only) and the yes/cancel confirms the TUI
 * shows today, as CardSpecs (web spec §1.2, §6). The folder path and other untrusted names travel in the
 * prompt's detail, not in the card. Pure.
 */
import { fill, type CardOption, type CardSpec, type Localized } from "./card-spec.js";
import { COMMON_COPY, CONFIRM_COPY, FOLDER_COPY, REFUSED_FOLDER_COPY, type RefusedFolder } from "./copy.js";
import { FOLDER_COPY_WEB } from "./copy-confirm.js";

const YES_CANCEL: readonly CardOption[] = [
  { value: "yes", label: COMMON_COPY.yes },
  { value: "cancel", label: COMMON_COPY.cancel },
];

/** A yes/cancel question with Cancel preselected, so a stray Enter never confirms (the TUI's dialogs.confirm). */
export function yesCancelCard(title: Localized, body: readonly Localized[] = [], tone: CardSpec["tone"] = "normal"): CardSpec {
  return { title, body, tone, options: YES_CANCEL, defaultValue: "cancel", cancelValue: "cancel", keyGuardMs: 0 };
}

/** The yes/cancel structure alone (the TUI's dialogs.confirm draws its own title and body). */
export const YES_CANCEL_CARD: CardSpec = yesCancelCard({ en: "Confirm", es: "Confirmar" });

/* ───────────────────────── Folders ───────────────────────── */

export interface TrustFolderFacts {
  /** The keyless provider that works with no key, when one is ready. */
  readonly keyless?: { readonly name: string; readonly hourlyLimit?: number; readonly sharedNetwork: boolean; readonly mayTrain: boolean };
  readonly localSuggestion?: string;
}

/** Where a folder card is shown: the web panel names Settings pages where the terminal names slash commands (a2#4). */
export type CardSurface = "terminal" | "web";

/** The lines that differ by surface; everything else is the same card. */
function surfaceCopy(surface: CardSurface): { readonly keylessReady: Localized; readonly keylessMayTrain: Localized; readonly noProvider: Localized; readonly localDetected: Localized; readonly decline: Localized } {
  if (surface === "web") return { ...FOLDER_COPY_WEB, decline: FOLDER_COPY_WEB.notNow };
  return { keylessReady: FOLDER_COPY.keylessReady, keylessMayTrain: FOLDER_COPY.keylessMayTrain, noProvider: FOLDER_COPY.noProvider, localDetected: FOLDER_COPY.localDetected, decline: COMMON_COPY.quit };
}

function keylessLines(keyless: NonNullable<TrustFolderFacts["keyless"]>, surface: CardSurface): Localized[] {
  const copy = surfaceCopy(surface);
  const limit = keyless.hourlyLimit === undefined
    ? FOLDER_COPY.keylessFreeTier
    : fill(keyless.sharedNetwork ? FOLDER_COPY.keylessShared : FOLDER_COPY.keylessHourly, { n: keyless.hourlyLimit });
  const ready = fill(copy.keylessReady, { p: keyless.name, l: limit });
  return keyless.mayTrain ? [ready, fill(copy.keylessMayTrain, { p: keyless.name })] : [ready];
}

/** The first-run trust card (`consent/trust-folder`): trust and start, or quit (in the web panel: not now). */
export function trustFolderCard(facts: TrustFolderFacts, surface: CardSurface = "terminal"): CardSpec {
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
export function chatOnlyCard(surface: CardSurface = "terminal"): CardSpec {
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

const createOption = (label: Localized, detail?: Localized): CardOption => ({
  value: "create",
  label,
  ...(detail ? { detail } : {}),
  field: { kind: "text", label: FOLDER_COPY.folderName, maxLength: 120 },
});

/** `consent/home-folder`: the agent could read and change anything in the home folder. */
export function homeFolderCard(): CardSpec {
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
export function refusedFolderCard(reason: RefusedFolder): CardSpec {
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
export const tokenRotateCard = (): CardSpec => yesCancelCard(CONFIRM_COPY.tokenRotateTitle, [CONFIRM_COPY.tokenRotateBody], "careful");
/** `confirm/undo`: restore the last turn's file edits (the files travel in the detail). */
export const undoCard = (): CardSpec => yesCancelCard(CONFIRM_COPY.undoTitle, [CONFIRM_COPY.undoBody]);
/** `confirm/undo-overwrite`: also overwrite files that changed after the turn. */
export const undoOverwriteCard = (): CardSpec => yesCancelCard(CONFIRM_COPY.undoOverwriteTitle);
/** `confirm/sandbox-apply` as the TUI asks today (the F5 review card replaces it in S9). */
export const sandboxApplyCard = (files: number): CardSpec => yesCancelCard(fill(CONFIRM_COPY.sandboxApplyTitle, { n: files }));
/** `confirm/sandbox-reset`: unapplied files are lost (the first ones travel in the detail). */
export function sandboxResetCard(count: ResetCount): CardSpec {
  const more = count.hidden > 0 ? [fill(CONFIRM_COPY.sandboxResetMore, { n: count.hidden })] : [];
  return yesCancelCard(sandboxResetTitle(count.total), [...more, ...sandboxResetNotes(count)], "careful");
}

/** What a reset loses: every change in the copy, how many of them are deletions, how many the list leaves out. */
export interface ResetCount {
  readonly total: number;
  readonly deleted: number;
  readonly hidden: number;
}

/** "Se perderá 1 archivo" / "Se perderán {n} archivos" (both clients). */
export const sandboxResetTitle = (total: number): Localized => (total === 1 ? CONFIRM_COPY.sandboxResetTitleOne : fill(CONFIRM_COPY.sandboxResetTitle, { n: total }));

/**
 * The lines under the reset list (S9a-R1-09): "apply them first" only when a file could be applied, and the
 * deletions named apart, since a deletion is never applied and that advice cannot be followed for it.
 */
export function sandboxResetNotes(count: Pick<ResetCount, "total" | "deleted">): readonly Localized[] {
  return [
    ...(count.total > count.deleted ? [CONFIRM_COPY.sandboxResetBody] : []),
    ...(count.deleted > 0 ? [fill(CONFIRM_COPY.sandboxResetDeleted, { n: count.deleted })] : []),
  ];
}
/** `confirm/provider-test`: one request per provider. */
export const providersTestCard = (): CardSpec => yesCancelCard(CONFIRM_COPY.providersTestTitle);
/** `confirm/plan-apply`. */
export const planApplyCard = (withBudget: boolean): CardSpec => yesCancelCard(withBudget ? CONFIRM_COPY.planApplyBudgetTitle : CONFIRM_COPY.planApplyTitle);
/** `confirm/plan-apply` on the web (§8.6): includes the paid consent when the plan's coder is paid. */
export function planApplyConsentCard(withBudget: boolean, paidCoder: string | undefined): CardSpec {
  const card = planApplyCard(withBudget);
  return paidCoder === undefined ? card : { ...card, tone: "careful", body: [fill(CONFIRM_COPY.planApplyPaidCoder, { m: paidCoder })] };
}
/** `confirm/local-setup`. */
export const localSetupCard = (): CardSpec => yesCancelCard(CONFIRM_COPY.localSetupTitle);
/** `confirm/key-remove`. */
export const keyRemoveCard = (provider: string): CardSpec => yesCancelCard(fill(CONFIRM_COPY.keyRemoveTitle, { p: provider }));
/** The background gateway a configured tool needs. */
export const gatewayStartCard = (): CardSpec => yesCancelCard(CONFIRM_COPY.gatewayStartTitle);
