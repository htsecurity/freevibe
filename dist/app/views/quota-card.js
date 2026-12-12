import { localModelName, quotaCard } from "../../agent/service/cards.js";
import { MODEL_FAILED_COPY, PERMISSION_COPY, QUOTA_COPY } from "../../agent/service/copy.js";
import { joinSafe, ui, uiFormat } from "../../lib/safe-text.js";
import { textWidth } from "../../tui/width.js";
import { wrapText } from "../../tui/wrap.js";
import { clock, dotted, label, meterText, shortName, ownCount, prose, proseLabel, quotaOf, resetText, stateText } from "./format.js";
import { modelName } from "./model-picker.js";
import { spaces } from "../../tui/theme.js";
const NAME_WIDTH = 10;
function rowLines(row, ctx, inner) {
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
function waitLine(model, ctx) {
    const t = clock(model.waitUntil.at, ctx.timeZone);
    return model.waitUntil.basis === "provider"
        ? uiFormat(QUOTA_COPY.waitProvider, { t })
        : uiFormat(QUOTA_COPY.waitFreevibe, { t });
}
/** The TUI words of one card option: our templates, filled with sanitized names and the local clock. */
function optionLabel(value, model, ctx) {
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
function answerFor(value, model) {
    switch (value) {
        case "wait-until": return { kind: "wait-until", at: model.waitUntil.at };
        case "add-key": return { kind: "add-key" };
        case "use-local": return { kind: "use-local" };
        case "pick-model": return { kind: "pick-model" };
        default: return { kind: "stop" };
    }
}
function options(model, ctx) {
    const card = quotaCard(model, ctx.timeZone);
    return {
        options: card.options.map((option) => ({ label: optionLabel(option.value, model, ctx), value: answerFor(option.value, model) })),
        initialIndex: Math.max(0, card.options.findIndex((option) => option.value === card.defaultValue)),
        cancelValue: answerFor(card.cancelValue, model),
    };
}
export function quotaCardPrompt(model, ctx) {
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
