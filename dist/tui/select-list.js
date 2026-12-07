import { joinSafe, ui, uiFormat } from "../lib/safe-text.js";
import { repeatGlyph, spaces } from "./theme.js";
import { textWidth } from "./width.js";
import { padCells, truncateCells, wrapExact, wrapText } from "./wrap.js";
const MAX_DIGIT = 9;
export function openSelect(prompt, now, options = {}) {
    if (options.unarmed === true)
        return { index: -1, openedAt: now, armed: false };
    const last = Math.max(0, prompt.options.length - 1);
    const index = Number.isInteger(prompt.initialIndex) ? Math.min(Math.max(prompt.initialIndex, 0), last) : 0;
    return { index, openedAt: now, armed: true };
}
/** The first arrow key on an unarmed prompt only shows the highlight: on the cancel option ("No") when there is one. */
function arm(prompt, state) {
    const cancel = prompt.options.findIndex((option) => option.value === prompt.cancelValue);
    return { ...state, armed: true, index: cancel >= 0 ? cancel : 0 };
}
const isCancelKey = (event) => event.type === "key" && (event.name === "escape" || (event.ctrl && event.name === "c"));
const isArrowKey = (event) => event.type === "key" && (event.name === "up" || event.name === "down" || (event.ctrl && (event.name === "p" || event.name === "n")));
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
/**
 * Typed text. A guarded prompt (keyGuardMs set: permission prompts) takes only a lone answer key; any
 * other text means the user is typing a message, so the prompt goes unarmed and Enter or a digit later
 * in that message can't answer it. Other prompts answer with the first answer key in the text.
 */
function textKey(prompt, state, text) {
    if (prompt.keyGuardMs !== undefined) {
        const chosen = [...text].length === 1 ? chooseChar(prompt, text) : undefined;
        return chosen ? { state, chosen } : { state: { ...state, armed: false, index: -1 } };
    }
    for (const char of text) {
        const chosen = chooseChar(prompt, char);
        if (chosen)
            return { state, chosen };
    }
    return { state };
}
/** Applies one decoded key; `now` in ms. */
export function selectKey(prompt, state, event, now) {
    // Unarmed, Esc cancels even inside the guard: "No" is the safe answer, and Esc is how a typing user stops.
    if (!state.armed && isCancelKey(event))
        return { state, chosen: { value: prompt.cancelValue } };
    if (now < state.openedAt + (prompt.keyGuardMs ?? 0))
        return { state };
    if (event.type === "paste")
        return { state };
    if (!state.armed)
        return isArrowKey(event) ? { state: arm(prompt, state) } : { state };
    if (event.type === "text")
        return textKey(prompt, state, event.text);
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
    const border = options.tone === "danger" ? theme.style.danger : theme.style.textFaint;
    const title = options.title === undefined ? undefined : truncateCells(options.title, width - 6, theme);
    const titleWidth = title === undefined ? 0 : textWidth(title) + 2;
    const titleStyled = title === undefined ? undefined : options.tone === "danger" ? theme.style.danger(theme.style.bold(title)) : theme.style.bold(title);
    const top = titleStyled === undefined
        ? border(joinSafe([g.topLeft, repeatGlyph(g.horizontal, width - 2), g.topRight]))
        : joinSafe([
            border(joinSafe([g.topLeft, g.horizontal, SPACE])),
            titleStyled,
            border(joinSafe([SPACE, repeatGlyph(g.horizontal, width - 3 - titleWidth), g.topRight])),
        ]);
    const body = options.lines
        .flatMap((line) => wrapExact(line, inner, theme.style.textFaint(g.gap)))
        .map((row) => joinSafe([border(g.vertical), SPACE, padCells(row, inner), SPACE, border(g.vertical)]));
    const bottom = border(joinSafe([g.bottomLeft, repeatGlyph(g.horizontal, width - 2), g.bottomRight]));
    return [top, ...body, bottom];
}
/** `› 1. label` (or `  1. label`) with a hanging indent, and the dim detail line under it. */
function optionRows(label, detail, number, selected, inner, theme) {
    const marker = selected ? theme.style.accent(theme.glyph.prompt) : SPACE;
    const num = uiFormat({ en: "{n}. ", es: "{n}. " }, { n: number });
    const prefix = joinSafe([marker, SPACE, selected ? theme.style.accent(num) : theme.style.textMuted(num)]);
    const indent = spaces(textWidth(prefix));
    const shown = selected ? theme.style.bold(label) : label;
    const labelRows = wrapExact(shown, Math.max(1, inner - textWidth(prefix)), theme.style.textFaint(theme.glyph.gap)).map((row, i) => joinSafe([i === 0 ? prefix : indent, row]));
    const detailRows = detail === undefined ? [] : wrapText(theme.style.textMuted(detail), Math.max(1, inner - textWidth(indent))).map((row) => joinSafe([indent, row]));
    return [...labelRows, ...detailRows];
}
const BLANK = ui({ en: "", es: "" });
export function renderSelect(prompt, state, options) {
    const { theme } = options;
    const inner = Math.max(1, Math.floor(options.width) - 4);
    const rows = prompt.options.flatMap((option, index) => optionRows(option.label, option.detail, index + 1, index === state.index, inner, theme));
    const hint = prompt.hint === undefined ? [] : wrapText(theme.style.textMuted(prompt.hint), inner);
    const body = prompt.bodyWrap === "words" ? prompt.body.flatMap((line) => wrapText(line, inner)) : prompt.body;
    const sections = [
        ...body,
        ...(body.length > 0 && rows.length > 0 ? [BLANK] : []),
        ...rows,
        ...(hint.length > 0 ? [BLANK, ...hint] : []),
    ];
    return drawBox({ title: prompt.title, lines: sections, width: options.width, tone: prompt.tone, theme });
}
