import type { CardSpec } from "../../agent/service/card-spec.js";
import { chatOnlyCard, homeFolderCard, refusedFolderCard, trustFolderCard } from "../../agent/service/cards.js";
import { FOLDER_COPY, REFUSED_FOLDER_COPY, type RefusedFolder } from "../../agent/service/copy.js";
import type { Lang } from "../../lib/lang.js";
import { joinSafe, ui, uiFormat, type SafeText } from "../../lib/safe-text.js";
import type { ChoiceOption, ChoicePrompt } from "../../tui/screen.js";
import { cardText, count, indented, label, MAX_PATH, prose, proseLabel, shortFolder, SPACE, type ViewContext } from "./format.js";

/**
 * Folder cards (first run, chat only, home folder, protected folder). The options, the default and the
 * cancel come from the shared CardSpecs (agent/service/cards-confirm.ts, web spec D7); every word from
 * agent/service/copy.ts. Folder and provider names are filled here through label()/shortFolder().
 */

/** The card's structure with labels drawn by `label` (static copy words unless the TUI words them). */
function fromCard<T extends string>(card: CardSpec, label: (option: CardSpec["options"][number]) => SafeText): Pick<ChoicePrompt<T>, "options" | "initialIndex" | "cancelValue" | "tone"> {
  const options = card.options.map((option): ChoiceOption<T> => ({
    label: label(option),
    value: option.value as T,
    ...(option.detail ? { detail: cardText(option.detail) } : {}),
  }));
  return {
    options,
    initialIndex: Math.max(0, card.options.findIndex((option) => option.value === card.defaultValue)),
    cancelValue: card.cancelValue as T,
    tone: card.tone === "danger" ? "danger" : "normal",
  };
}

const staticLabel = (option: CardSpec["options"][number]): SafeText => cardText(option.label);

export interface FirstRunModel {
  readonly folder: string;
  readonly keyless?: {
    readonly name: string;
    readonly hourlyLimit?: number;
    readonly sharedNetwork: boolean;
    readonly mayTrain: boolean;
  };
  readonly localSuggestion?: string;
}

export type FirstRunChoice = "trust" | "exit";

function keylessSummary(keyless: NonNullable<FirstRunModel["keyless"]>, ctx: ViewContext): SafeText[] {
  const name = label(keyless.name);
  const limit = keyless.hourlyLimit !== undefined
    ? keyless.sharedNetwork
      ? uiFormat(FOLDER_COPY.keylessShared, { n: count(keyless.hourlyLimit) })
      : uiFormat(FOLDER_COPY.keylessHourly, { n: count(keyless.hourlyLimit) })
    : ui(FOLDER_COPY.keylessFreeTier);
  const ready = uiFormat(FOLDER_COPY.keylessReady, { p: name, l: limit });
  const note = keyless.mayTrain
    ? [ctx.theme.style.yellow(joinSafe([ctx.theme.glyph.warn, SPACE(), uiFormat(FOLDER_COPY.keylessMayTrain, { p: name })]))]
    : [];
  return [ready, ...note];
}

export function firstRunPrompt(model: FirstRunModel, ctx: ViewContext): ChoicePrompt<FirstRunChoice> {
  const folder = ctx.theme.style.bold(shortFolder(model.folder, MAX_PATH));
  const intro = ui(FOLDER_COPY.trustIntro);
  const providerInfo = model.keyless ? keylessSummary(model.keyless, ctx) : [ui(FOLDER_COPY.noProvider)];
  const local = model.localSuggestion !== undefined ? [uiFormat(FOLDER_COPY.localDetected, { m: label(model.localSuggestion) })] : [];
  return {
    title: ui(FOLDER_COPY.trustTitle),
    body: [folder, ...[intro, ...providerInfo, ...local].flatMap((text) => prose(text, ctx))],
    ...fromCard<FirstRunChoice>(trustFolderCard({}), staticLabel),
    hint: ui(FOLDER_COPY.trustHint),
  };
}

/** The first-run card of a chat-only workspace: no files or commands, Quit preselected. */
export function chatOnlyPrompt(prompt: ChoicePrompt<FirstRunChoice>): ChoicePrompt<FirstRunChoice> {
  return { ...prompt, body: [ui(FOLDER_COPY.chatOnlyNote)], ...fromCard<FirstRunChoice>(chatOnlyCard(), staticLabel) };
}

export type LanguageChoice = Lang | "skip" | "quit";

/**
 * First run with no saved language: Español / English, preselected with the detected one. Esc keeps it unsaved.
 * The key hint is in both languages whatever the detected one: on this screen the reader may not be
 * able to read the interface yet.
 */
export function languagePrompt(detected: Lang): ChoicePrompt<LanguageChoice> {
  return {
    title: ui({ en: "Language · Idioma", es: "Idioma · Language" }),
    body: [],
    options: [
      { label: ui({ en: "Español", es: "Español" }), value: "es" },
      { label: ui({ en: "English", es: "English" }), value: "en" },
    ],
    initialIndex: detected === "es" ? 0 : 1,
    cancelValue: "skip",
    // Ctrl+C leaves freevibe, as Esc does on the folder card that follows; Esc only skips the question.
    interruptValue: "quit",
    tone: "normal",
    hint: ui({ en: "Use ↑ ↓ and press Enter · Usa ↑ ↓ y pulsa Enter", es: "Use ↑ ↓ and press Enter · Usa ↑ ↓ y pulsa Enter" }),
  };
}

export type HomeFolderChoice = "create" | "stay" | "exit";

export function homeFolderPrompt(ctx: ViewContext): ChoicePrompt<HomeFolderChoice> {
  return {
    title: ui(FOLDER_COPY.homeTitle),
    body: prose(ui(FOLDER_COPY.homeBody), ctx),
    ...fromCard<HomeFolderChoice>(homeFolderCard(), (option) => (option.value === "create" ? proseLabel(cardText(option.label), ctx) : cardText(option.label))),
  };
}

/** The protected-folder card: create a project folder, chat only, or quit (preselected). */
export function refusedFolderPrompt(reason: RefusedFolder, ctx: ViewContext): ChoicePrompt<HomeFolderChoice> {
  return {
    title: ui(FOLDER_COPY.refusedTitle),
    body: refusedFolderLines(reason, ctx),
    ...fromCard<HomeFolderChoice>(refusedFolderCard(reason), staticLabel),
  };
}

export type { RefusedFolder };

export function refusedFolderLines(reason: RefusedFolder, ctx: ViewContext): SafeText[] {
  const why = refusedText(reason);
  return [
    ...indented(joinSafe([ctx.theme.style.red(ctx.theme.glyph.fail), SPACE(), why]), ctx, ui({ en: " ", es: " " })),
    ...indented(ui(FOLDER_COPY.refusedChatOnly), ctx),
  ];
}

function refusedText(reason: RefusedFolder): SafeText {
  return cardText(REFUSED_FOLDER_COPY[reason]);
}

export function nextTimeLine(folder: string): SafeText {
  return uiFormat({ en: "Next time: cd {f} && freevibe", es: "La próxima vez: cd {f} && freevibe" }, { f: label(folder, MAX_PATH) });
}
