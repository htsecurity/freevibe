import type { Provider } from "../../catalog/schema.js";
import { localModelName, quotaCard } from "../../agent/service/cards.js";
import { MODEL_FAILED_COPY, PERMISSION_COPY, QUOTA_COPY } from "../../agent/service/copy.js";
import type { LoopAnswer } from "../../agent/types.js";
import { joinSafe, ui, uiFormat, type SafeText } from "../../lib/safe-text.js";
import type { ChoiceOption, ChoicePrompt } from "../../tui/screen.js";
import { textWidth } from "../../tui/width.js";
import { wrapText } from "../../tui/wrap.js";
import type { ProviderUsage } from "../../usage/types.js";
import { clock, dotted, label, meterText, shortName, ownCount, prose, proseLabel, quotaOf, resetText, stateText, type ViewContext } from "./format.js";
import { modelName } from "./model-picker.js";
import { spaces } from "../../tui/theme.js";

/**
 * The quota card (spec §7.6, §6.7): opened when every target of the route is out of free use for
 * longer than 120 s. Rows come from S6's ProviderUsage, so every number follows §8.4 (own counts
 * with `*`, a fraction only when S6 gave a limit, resets with their source). The wait time is the
 * provider's own reset when known, otherwise freevibe's retry time, and the card says which.
 * The options, their order, the default and the cancel come from the shared CardSpec (cards.ts quotaCard,
 * web spec D7) and the words from copy.ts; names (models, providers) are filled here through label().
 */

export interface QuotaRow {
  readonly usage: ProviderUsage;
  /** The catalog entry, for quota scopes and reset zones. */
  readonly provider?: Provider;
}

export interface QuotaCardModel {
  /** The route or model the turn was using. */
  readonly model: string;
  readonly rows: readonly QuotaRow[];
  /** When option 1 resumes, and whether that time came from a provider or is freevibe's own retry. */
  readonly waitUntil: { readonly at: number; readonly basis: "provider" | "freevibe" };
  /** Option 3 only with a tools-capable local model (LoopQuestion.localAvailable). */
  readonly localModel?: string;
  /** Providers with no key yet, suggested by option 2 (Groq, Gemini). */
  readonly addKeySuggestions: readonly string[];
  /** One model for everything: «Elegir otro modelo…» too, and `localModel` is a concrete ref. */
  readonly single?: boolean;
}

/** What the user picked: a loop answer, or «Elegir otro modelo…» (the service stops the turn and opens /modelo). */
export type QuotaChoice = LoopAnswer | { readonly kind: "pick-model" };

const NAME_WIDTH = 10;

function rowLines(row: QuotaRow, ctx: ViewContext, inner: number): SafeText[] {
  const { usage } = row;
  const meter = usage.meters[0];
  const parts = [
    stateText(usage.state, ctx),
    meter ? meterText(meter, ctx, quotaOf(row.provider, meter)) : usage.today.requests > 0 ? uiFormat({ en: "{n} today", es: "{n} hoy" }, { n: ownCount(usage.today.requests) }) : undefined,
    usage.state.kind === "exhausted" && meter ? uiFormat({ en: "reset {r}", es: "reinicio {r}" }, { r: resetText(meter, ctx, quotaOf(row.provider, meter)) }) : undefined,
  ];
  const name = shortName(usage, NAME_WIDTH);
  const head = joinSafe([name, spaces(Math.max(1, NAME_WIDTH + 1 - textWidth(name)))]);
  const room = Math.max(1, inner - textWidth(head));
  return wrapText(dotted(parts), room).map((text, index) => joinSafe([index === 0 ? head : spaces(textWidth(head)), text]));
}

function waitLine(model: QuotaCardModel, ctx: ViewContext): SafeText {
  const t = clock(model.waitUntil.at, ctx.timeZone);
  return model.waitUntil.basis === "provider"
    ? uiFormat(QUOTA_COPY.waitProvider, { t })
    : uiFormat(QUOTA_COPY.waitFreevibe, { t });
}

/** The TUI words of one card option: our templates, filled with sanitized names and the local clock. */
function optionLabel(value: string, model: QuotaCardModel, ctx: ViewContext): SafeText {
  const t = clock(model.waitUntil.at, ctx.timeZone);
  const names = model.addKeySuggestions.slice(0, 2).map((name) => label(name));
  switch (value) {
    case "wait-until":
      return proseLabel(uiFormat(QUOTA_COPY.waitOption, { t }), ctx);
    case "add-key":
      return proseLabel(names.length > 0 ? uiFormat(QUOTA_COPY.addKeyNamed, { n: joinSafe(names, ui(QUOTA_COPY.or)) }) : ui(QUOTA_COPY.addKey), ctx);
    case "use-local":
      return model.single === true
        ? proseLabel(uiFormat(MODEL_FAILED_COPY.useLocal, { local: label(localModelName(model.localModel ?? "")) }), ctx)
        : proseLabel(uiFormat(QUOTA_COPY.useLocal, { m: label(model.localModel ?? "") }), ctx);
    case "pick-model":
      return ui(MODEL_FAILED_COPY.pickModel);
    default:
      return ui(QUOTA_COPY.stopHere);
  }
}

function answerFor(value: string, model: QuotaCardModel): QuotaChoice {
  switch (value) {
    case "wait-until": return { kind: "wait-until", at: model.waitUntil.at };
    case "add-key": return { kind: "add-key" };
    case "use-local": return { kind: "use-local" };
    case "pick-model": return { kind: "pick-model" };
    default: return { kind: "stop" };
  }
}

function options(model: QuotaCardModel, ctx: ViewContext): { readonly options: ChoiceOption<QuotaChoice>[]; readonly initialIndex: number; readonly cancelValue: QuotaChoice } {
  const card = quotaCard(model, ctx.timeZone);
  return {
    options: card.options.map((option) => ({ label: optionLabel(option.value, model, ctx), value: answerFor(option.value, model) })),
    initialIndex: Math.max(0, card.options.findIndex((option) => option.value === card.defaultValue)),
    cancelValue: answerFor(card.cancelValue, model),
  };
}

export function quotaCardPrompt(model: QuotaCardModel, ctx: ViewContext): ChoicePrompt<QuotaChoice> {
  const inner = Math.max(1, ctx.width - 4);
  const rows = model.rows.flatMap((row) => rowLines(row, ctx, inner));
  return {
    title: uiFormat(QUOTA_COPY.title, { m: uiFormat(PERMISSION_COPY.quoted, { t: modelName(model.model) }) }),
    body: [
      ...rows,
      ...[
        waitLine(model, ctx),
        ui(QUOTA_COPY.saved),
        ctx.theme.style.textMuted(ui(QUOTA_COPY.ownCounts)),
      ].flatMap((text) => prose(text, ctx)),
    ],
    ...options(model, ctx),
    tone: "normal",
  };
}
