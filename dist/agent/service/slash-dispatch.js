/**
 * Slash commands typed in either client (web spec §1.2 slash-dispatch.ts, D8): the shared parsers, moved
 * from the TUI's command modules (which re-export them), and dispatchSlash, which routes every
 * HELP_COMMANDS id the way WEB_PARITY says: an action the service runs, a panel the client opens (with
 * the parsed argument, when one applies a value at once), or an info card. An argument a parser rejects
 * is refused with the TUI's own usage words. S3 part 1 routes; the service methods each action calls
 * (setMode, setEffort, sandbox control…) join in S3's later parts, and the TUI keeps runSlash for its
 * dialogs meanwhile. Pure.
 */
import { modeFor } from "../../app/modes.js";
import { parseMaxcostArg } from "../../lib/objective.js";
import { WEB_PARITY } from "./parity.js";
export { parseBudgetOnly, parseMaxcostArg, parseObjective } from "../../lib/objective.js";
const FULL_NAMES = new Set(["full", "completo", "completos", "total"]);
/** Accept all's names (spec 2026-12-11): es and en, and the name other agents use for it. */
const ACCEPT_ALL_NAMES = new Set(["aceptar-todo", "todo", "accept-all", "all", "bypass"]);
/** `/modo <name>`: a saved mode by its es or en name, or Full or Accept all (session-only, confirmed on the host). */
export function sessionModeFor(value) {
    const name = value.toLowerCase();
    if (FULL_NAMES.has(name))
        return "full";
    return ACCEPT_ALL_NAMES.has(name) ? "accept-all" : modeFor(value);
}
/** `/esfuerzo <level>` in es or en. */
export function parseEffort(raw) {
    switch (raw.trim().toLowerCase()) {
        case "low":
        case "bajo":
        case "min": return "low";
        case "medium":
        case "medio":
        case "med":
        case "normal": return "medium";
        case "high":
        case "alto": return "high";
        case "max":
        case "máx":
        case "xhigh":
        case "maximo":
        case "máximo": return "max";
        default: return undefined;
    }
}
const SANDBOX_ACTIONS = {
    status: "status", estado: "status",
    enter: "enter", start: "enter", entrar: "enter", iniciar: "enter",
    exit: "exit", salir: "exit", host: "exit",
    net: "net", red: "net",
    exec: "exec", ejecutar: "exec",
    rerun: "rerun", reejecutar: "rerun",
    diff: "diff", cambios: "diff",
    apply: "apply", aplicar: "apply",
    reset: "reset", reiniciar: "reset",
    "vm-stop": "vm-stop", "parar-vm": "vm-stop",
};
/** `/sandbox <subcommand>` in es or en (own keys only, so `toString` is no subcommand). */
export function sandboxActionFor(name) {
    const key = name.toLowerCase();
    return Object.hasOwn(SANDBOX_ACTIONS, key) ? SANDBOX_ACTIONS[key] : undefined;
}
/** The usage lines the TUI prints for a rejected argument. */
export const SLASH_USAGE = {
    mode: { en: "Use ask, auto-edit, auto, plan, full or accept-all.", es: "Usa preguntar, auto-editar, auto, plan, completo o aceptar-todo." },
    effort: { en: "Use: /effort low | medium | high | max", es: "Usa: /esfuerzo bajo | medio | alto | max" },
    sandbox: {
        en: "Usage: /sandbox [enter | exit | status | net online|offline | exec <command> | rerun | diff | apply | reset | vm-stop]",
        es: "Uso: /sandbox [entrar | salir | estado | red online|offline | ejecutar <comando> | reejecutar | cambios | aplicar | reiniciar | parar-vm]",
    },
    terminalOnly: { en: "This command only works in the terminal.", es: "Este comando solo funciona en la terminal." },
    budget: { en: "The budget must be a number up to 10000, or off to remove it.", es: "El presupuesto debe ser un número hasta 10000, u off para quitarlo." },
};
/** The ids whose argument a shared parser reads; undefined means the argument travels as text. */
function parseArgument(id, arg) {
    switch (id) {
        case "/modo": {
            const mode = sessionModeFor(arg);
            return mode === undefined ? { refused: SLASH_USAGE.mode } : { value: { mode } };
        }
        case "/esfuerzo": {
            const effort = parseEffort(arg);
            return effort === undefined ? { refused: SLASH_USAGE.effort } : { value: { effort } };
        }
        case "/sandbox": {
            const [sub = "", ...rest] = arg.split(/\s+/u);
            const sandbox = sandboxActionFor(sub);
            return sandbox === undefined ? { refused: SLASH_USAGE.sandbox } : { value: { sandbox, rest: rest.join(" ") } };
        }
        case "/maxcost": {
            const maxcost = parseMaxcostArg(arg);
            if (maxcost.kind === "error")
                return { refused: SLASH_USAGE.budget };
            return maxcost.kind === "show" ? undefined : { value: { maxcost } };
        }
        default:
            return undefined;
    }
}
/** Where a typed `/id arg` goes in the web (§4 rows via WEB_PARITY). */
export function dispatchSlash(id, rawArg) {
    const arg = rawArg.trim();
    const parity = WEB_PARITY[id];
    if (parity.web === "terminal-only")
        return { kind: "terminal-only", id, message: parity.reason ?? SLASH_USAGE.terminalOnly };
    const parsed = arg === "" ? undefined : parseArgument(id, arg);
    if (parsed !== undefined && "refused" in parsed)
        return { kind: "refused", id, message: parsed.refused };
    const withArg = arg === "" ? {} : { arg };
    if (parsed !== undefined)
        return { kind: "panel", id, value: parsed.value };
    return { kind: parity.web, id, ...withArg };
}
