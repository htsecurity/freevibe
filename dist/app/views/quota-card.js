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
        ? uiFormat({ en: "Free use comes back at {t} (the provider said so).", es: "La IA gratis vuelve a las {t} (lo dice el proveedor)." }, { t })
        : uiFormat({ en: "freevibe retries at {t} (the provider doesn't publish when it resets).", es: "freevibe reintenta a las {t} (el proveedor no publica cuándo se reinicia)." }, { t });
}
function options(model, ctx) {
    const t = clock(model.waitUntil.at, ctx.timeZone);
    const names = model.addKeySuggestions.slice(0, 2).map((name) => label(name));
    const add = names.length > 0
        ? uiFormat({ en: "Add another free AI now ({n}, about 2 min)", es: "Añadir otra IA gratis ahora ({n}, unos 2 min)" }, { n: joinSafe(names, ui({ en: " or ", es: " o " })) })
        : ui({ en: "Add another free AI now (about 2 min)", es: "Añadir otra IA gratis ahora (unos 2 min)" });
    const local = model.localModel !== undefined
        ? [{ label: uiFormat({ en: "Continue with your local model (Ollama · {m})", es: "Seguir con tu modelo local (Ollama · {m})" }, { m: label(model.localModel) }), value: { kind: "use-local" } }].map((option) => ({ ...option, label: proseLabel(option.label, ctx) }))
        : [];
    return [
        { label: proseLabel(uiFormat({ en: "Wait until {t} and continue on its own", es: "Esperar hasta las {t} y seguir solo" }, { t }), ctx), value: { kind: "wait-until", at: model.waitUntil.at } },
        { label: proseLabel(add, ctx), value: { kind: "add-key" } },
        ...local,
        { label: ui({ en: "Stop here", es: "Parar aquí" }), value: { kind: "stop" } },
    ];
}
export function quotaCardPrompt(model, ctx) {
    const inner = Math.max(1, ctx.width - 4);
    const rows = model.rows.flatMap((row) => rowLines(row, ctx, inner));
    return {
        title: uiFormat({ en: "Free AI available right now ran out for {m}", es: "Se acabó la IA gratis disponible ahora mismo para {m}" }, { m: uiFormat({ en: "“{m}”", es: "«{m}»" }, { m: modelName(model.model) }) }),
        body: [
            ...rows,
            ...[
                waitLine(model, ctx),
                ui({ en: "Your task is saved: nothing is lost.", es: "Tu tarea está guardada: no se pierde nada." }),
                ctx.theme.style.textMuted(ui({ en: "* counts only what goes through freevibe.", es: "* solo cuenta lo que pasa por freevibe." })),
            ].flatMap((text) => prose(text, ctx)),
        ],
        options: options(model, ctx),
        initialIndex: 0,
        cancelValue: { kind: "stop" },
        tone: "normal",
    };
}
