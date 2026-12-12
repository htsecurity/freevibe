import { isRecord, localizedOf, num, str } from "./wire-check.js";
const KINDS = new Set(["action", "panel", "card", "terminal-only"]);
function namesOf(value) {
    if (!Array.isArray(value))
        return undefined;
    const names = value.filter((item) => typeof item === "string");
    return names.length === value.length ? names : undefined;
}
function commandOf(value) {
    if (!isRecord(value) || !isRecord(value.names))
        return undefined;
    const id = str(value.id);
    const es = namesOf(value.names.es);
    const en = namesOf(value.names.en);
    const summary = localizedOf(value.summary);
    const web = typeof value.web === "string" && KINDS.has(value.web) ? value.web : undefined;
    if (id === undefined || es === undefined || en === undefined || summary === undefined || web === undefined)
        return undefined;
    const reason = localizedOf(value.webReason);
    return {
        id, names: { es, en }, group: str(value.group) ?? "", risky: value.risky === true, basic: value.basic === true, summary,
        paletteRank: num(value.paletteRank) ?? null, web, ...(reason !== undefined ? { webReason: reason } : {}),
    };
}
export function commandsOf(data) {
    if (!isRecord(data) || !Array.isArray(data.commands))
        return undefined;
    return data.commands.flatMap((item) => commandOf(item) ?? []);
}
/** Rows the "/" palette draws: room for every basic command a bare "/" offers (BASIC_COMMANDS, 12). */
export const PALETTE_MAX_ROWS = 12;
/** The palette for a typed `/word` (lower-cased), as the TUI ranks it; a bare "/" offers only the basic commands. */
export function paletteMatches(commands, typed, lang) {
    const query = typed.toLowerCase();
    const offered = query === "/" ? commands.filter((command) => command.basic) : commands;
    const ranked = offered.flatMap((command) => {
        const all = [...command.names.es, ...command.names.en];
        const exact = all.find((name) => name.toLowerCase() === query);
        const name = exact ?? command.names[lang].find((candidate) => candidate.toLowerCase().startsWith(query));
        if (name === undefined)
            return [];
        const rank = command.paletteRank ?? Number.MAX_SAFE_INTEGER;
        return [{ command, name, exact: exact !== undefined, rank }];
    });
    return [...ranked]
        .sort((a, b) => Number(b.exact) - Number(a.exact) || a.rank - b.rank || a.name.localeCompare(b.name))
        .map(({ command, name }) => ({ command, name }));
}
