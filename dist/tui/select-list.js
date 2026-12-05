import { joinSafe, ui, uiFormat } from "../lib/safe-text.js";
import { repeatGlyph, spaces } from "./theme.js";
import { textWidth } from "./width.js";
import { padCells, truncateCells, wrapExact, wrapText } from "./wrap.js";
const MAX_DIGIT = 9;
export function openSelect(prompt, now) {
    const last = Math.max(0, prompt.options.length - 1);
    const index = Number.isInteger(prompt.initialIndex) ? Math.min(Math.max(prompt.initialIndex, 0), last) : 0;
    return { index, openedAt: now };
}
function chooseChar(prompt, char) {
    const digit = Number.parseInt(char, 10);
    if (/^[1-9]$/.test(char) && digit <= Math.min(MAX_DIGIT, prompt.options.length)) {
        const option = prompt.options[digit - 1];
        if (option)
            return { value: option.value };
    }
    const extra = prompt.extraKeys?.[char];
    return extra === undefined ? undefined : { value: extra };
}
/** Applies one decoded key; `now` in ms. */
export function selectKey(prompt, state, event, now) {
    if (now < state.openedAt + (prompt.keyGuardMs ?? 0))
        return { state };
    if (event.type === "paste")
        return { state };
    if (event.type === "text") {
        for (const char of event.text) {
            const chosen = chooseChar(prompt, char);
            if (chosen)
                return { state, chosen };
        }
        return { state };
    }
    const last = Math.max(0, prompt.options.length - 1);
    const cancel = { state, chosen: { value: prompt.cancelValue } };
    if (event.name === "escape" || (event.ctrl && event.name === "c"))
        return cancel;
    if (event.name === "up" || (event.ctrl && event.name === "p"))
        return { state: { ...state, index: Math.max(0, state.index - 1) } };
    if (event.name === "down" || (event.ctrl && event.name === "n"))
        return { state: { ...state, index: Math.min(last, state.index + 1) } };
    if (event.name === "enter" && !event.alt && !event.shift) {
        const option = prompt.options[state.index];
        return option ? { state, chosen: { value: option.value } } : { state };
    }
    return { state };
}
/**
 * Applies one decoded batch (the events of one stdin chunk) until it is answered. Nothing after a
 * paste in the same batch counts: on a terminal that does not strip ESC from pasted text, a
 * clipboard holding `\x1b[201~1` would otherwise end the paste early and its `1` would answer.
 */
export function selectEvents(prompt, state, events, now) {
    let current = state;
    for (const event of events) {
        if (event.type === "paste")
            return { state: current };
        const step = selectKey(prompt, current, event, now);
        if (step.chosen)
            return step;
        current = step.state;
    }
    return { state: current };
}
const SPACE = ui({ en: " ", es: " " });
/**
 * A rounded box; lines wrap losslessly (`wrapExact`) to the inside width and are padded so the
 * right border aligns. Lines already no wider than the inside are drawn as they are.
 */
export function drawBox(options) {
    const { theme } = options;
    const g = theme.glyph;
    const width = Math.max(5, Math.floor(options.width));
    const inner = width - 4;
    const border = options.tone === "danger" ? theme.style.red : (text) => text;
    const title = options.title === undefined ? undefined : truncateCells(options.title, width - 6, theme);
    const titleWidth = title === undefined ? 0 : textWidth(title) + 2;
    const top = title === undefined
        ? border(joinSafe([g.topLeft, repeatGlyph(g.horizontal, width - 2), g.topRight]))
        : joinSafe([
            border(joinSafe([g.topLeft, g.horizontal, SPACE])),
            theme.style.bold(title),
            border(joinSafe([SPACE, repeatGlyph(g.horizontal, width - 3 - titleWidth), g.topRight])),
        ]);
    const body = options.lines
        .flatMap((line) => wrapExact(line, inner, theme.style.dim(g.gap)))
        .map((row) => joinSafe([border(g.vertical), SPACE, padCells(row, inner), SPACE, border(g.vertical)]));
    const bottom = border(joinSafe([g.bottomLeft, repeatGlyph(g.horizontal, width - 2), g.bottomRight]));
    return [top, ...body, bottom];
}
/** `› 1. label` (or `  1. label`) with a hanging indent, and the dim detail line under it. */
function optionRows(label, detail, number, selected, inner, theme) {
    const marker = selected ? theme.glyph.prompt : SPACE;
    const prefix = joinSafe([marker, SPACE, uiFormat({ en: "{n}. ", es: "{n}. " }, { n: number })]);
    const indent = spaces(textWidth(prefix));
    const shown = selected ? theme.style.bold(label) : label;
    const labelRows = wrapExact(shown, Math.max(1, inner - textWidth(prefix)), theme.style.dim(theme.glyph.gap)).map((row, i) => joinSafe([i === 0 ? prefix : indent, row]));
    const detailRows = detail === undefined ? [] : wrapText(theme.style.dim(detail), Math.max(1, inner - textWidth(indent))).map((row) => joinSafe([indent, row]));
    return [...labelRows, ...detailRows];
}
export function renderSelect(prompt, state, options) {
    const { theme } = options;
    const inner = Math.max(1, Math.floor(options.width) - 4);
    const rows = prompt.options.flatMap((option, index) => optionRows(option.label, option.detail, index + 1, index === state.index, inner, theme));
    const hint = prompt.hint === undefined ? [] : wrapText(theme.style.dim(prompt.hint), inner);
    return drawBox({ title: prompt.title, lines: [...prompt.body, ...rows, ...hint], width: options.width, tone: prompt.tone, theme });
}
