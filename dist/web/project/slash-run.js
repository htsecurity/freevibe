import { fill } from "../../agent/service/card-spec.js";
import { ACCEPT_ALL_SANDBOX_REFUSAL } from "../../agent/service/copy.js";
import { TOOLS_COPY } from "../../agent/service/copy-tools.js";
import { contextCard, loopsCard, outputCard, securityCard, statsCard } from "../../agent/service/info-cards.js";
import { HELP_COMMAND_IDS } from "../../agent/service/parity.js";
import { INIT_PROMPT } from "../../agent/service/session-tools.js";
import { dispatchSlash } from "../../agent/service/slash-dispatch.js";
import { suggestCommand } from "../../app/slash.js";
export const SLASH_COPY = {
    chatOnlyInit: { es: "Solo chat en esta carpeta: /init necesita un proyecto.", en: "Chat only in this folder: /init needs a project." },
    undoSandbox: { es: "En el sandbox los cambios se deshacen al no aplicarlos.", en: "In the sandbox, changes are undone by not applying them." },
    unknown: { es: "Comando desconocido {cmd}. Prueba /ayuda.", en: "Unknown command {cmd}. Try /help." },
    unknownSuggest: { es: "Comando desconocido {cmd}. ¿Quisiste decir {s}?", en: "Unknown command {cmd}. Did you mean {s}?" },
};
const isHelpId = (name) => HELP_COMMAND_IDS.includes(name);
/** The unknown-command line in both languages, each with its own language's suggestion. */
export function unknownCommand(name) {
    const cmd = name.slice(0, 40);
    const line = (lang) => {
        const suggestion = suggestCommand(name, lang);
        const template = suggestion === undefined ? SLASH_COPY.unknown : SLASH_COPY.unknownSuggest;
        return fill(template, { cmd, s: suggestion ?? "" })[lang];
    };
    return { es: line("es"), en: line("en") };
}
function cardFor(id, service) {
    switch (id) {
        case "/seguridad": return securityCard(service.security());
        case "/loops": return loopsCard(service.loops());
        case "/salida": return outputCard(service.output(), TOOLS_COPY.noOutput);
        case "/contexto": return contextCard(service.context());
        case "/estadisticas": {
            const stats = service.stats();
            return stats === undefined ? undefined : statsCard(stats);
        }
        default: return undefined;
    }
}
/** The words for a refused session action (busy, another freevibe window…), or undefined when it ran. */
function refusedWords(result) {
    if (result.status !== "refused")
        return undefined;
    if (result.code === "other-process")
        return TOOLS_COPY.otherProcess;
    return result.code === "busy" ? TOOLS_COPY.busy : undefined;
}
async function runAction(id, by, deps) {
    const { service } = deps;
    const info = (text, tone = "warn") => service.publish({ type: "info", tone, text });
    switch (id) {
        case "/nuevo": {
            const words = refusedWords(await deps.newSession());
            if (words !== undefined)
                info(words);
            return true;
        }
        case "/continuar": {
            const outcome = await deps.continueLatest();
            if (outcome.status === "none")
                info(TOOLS_COPY.noEarlier, "ok");
            else {
                const words = refusedWords(outcome);
                if (words !== undefined)
                    info(words);
            }
            return true;
        }
        case "/compactar": {
            const outcome = await service.compact();
            if (outcome.status === "compacted")
                info(fill(TOOLS_COPY.compacted, { before: outcome.beforeTokens, after: outcome.afterTokens }), "ok");
            else if (outcome.status === "failed")
                info(TOOLS_COPY.compactFailed, "error");
            else if (outcome.code === "busy")
                info(TOOLS_COPY.busy);
            return true;
        }
        case "/init":
            if (deps.chatOnly)
                info(SLASH_COPY.chatOnlyInit);
            else
                await deps.turn(INIT_PROMPT, by);
            return true;
        case "/deshacer": {
            const plan = await service.undoPlan();
            if (plan.status === "unavailable")
                info(plan.reason === "sandbox" ? SLASH_COPY.undoSandbox : TOOLS_COPY.noUndo, "ok");
            else {
                const result = await service.undo(plan.plan.id);
                const words = refusedWords(result);
                if (words !== undefined)
                    info(words);
            }
            return true;
        }
        default:
            return false;
    }
}
/** Runs one typed `/name arg` (name already canonical when `known`). */
export async function runWebSlash(name, arg, known, by, deps) {
    const { service } = deps;
    const uiOpen = (panel, panelArg) => service.publish({
        type: "ui-open", panel, ...(panelArg !== undefined && panelArg !== "" ? { arg: panelArg } : {}), ...(deps.clientMsgId !== undefined ? { clientMsgId: deps.clientMsgId } : {}),
    });
    if (name === "/")
        return uiOpen("palette");
    if (!known || !isHelpId(name))
        return service.publish({ type: "info", tone: "warn", text: unknownCommand(name) });
    const outcome = dispatchSlash(name, arg);
    switch (outcome.kind) {
        case "terminal-only":
        case "refused":
            return service.publish({ type: "info", tone: "warn", text: outcome.message });
        case "panel": {
            if (outcome.value !== undefined && "mode" in outcome.value) {
                const result = await service.setMode(outcome.value.mode, by, "slash");
                // The Modo menu shows its toast; a typed /modo says it on the log (review 2026-12-11).
                if (result.status === "refused" && result.code === "host-only")
                    service.publish({ type: "info", tone: "warn", text: ACCEPT_ALL_SANDBOX_REFUSAL });
                return;
            }
            return uiOpen(name, arg.trim());
        }
        case "card": {
            const card = cardFor(name, service);
            return card === undefined ? uiOpen(name) : service.publish({ type: "card", card });
        }
        case "action":
            if (await runAction(name, by, deps))
                return;
            return uiOpen(name, outcome.arg);
    }
}
