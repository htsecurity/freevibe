import { joinSafe, ui, uiFormat, type SafeText } from "../lib/safe-text.js";
import type { KeyEvent } from "./keys.js";
import type { ChoicePrompt } from "./screen.js";
import { repeatGlyph, spaces, type Theme } from "./theme.js";
import { textWidth } from "./width.js";
import { padCells, truncateCells, wrapExact, wrapText } from "./wrap.js";

/**
 * Numbered choices (spec §7.4, §7.6: permission prompts, the quota card, pickers): a pure model
 * over decoded keys and a boxed renderer. Body lines (a command, a diff) and option labels (option 2
 * quotes the command) wrap losslessly with `wrapExact` and are never cut: every space is kept, so
 * `X ~` and `X~` never draw alike. Only the hint, the dim option details and a prose body
 * (`bodyWrap: "words"`, a confirmation's text) wrap at word breaks.
 * During `keyGuardMs` after opening every key is ignored, so type-ahead cannot answer a prompt;
 * the screen discards keys that were already queued when the prompt opened. A prompt opened while
 * the user is typing ahead starts unarmed: nothing is highlighted and Enter, digits and extra keys do
 * nothing until an arrow key (Esc still cancels), so a typed Enter or `2` can never answer it.
 */

export interface SelectState {
  /** The highlighted option; -1 while unarmed. */
  readonly index: number;
  /** When the prompt opened (ms), for the key guard. */
  readonly openedAt: number;
  /** False until an arrow key when the prompt opened mid-typing. */
  readonly armed: boolean;
  /** The first option in view when the list is taller than the terminal (see `renderSelectView`). */
  readonly scroll?: number;
}

export interface OpenSelectOptions {
  /** Open unarmed (see above). */
  readonly unarmed?: boolean;
}

export interface SelectStep<T> {
  readonly state: SelectState;
  /** Set when the prompt is answered. */
  readonly chosen?: { readonly value: T };
}

const MAX_DIGIT = 9;

export function openSelect<T>(prompt: ChoicePrompt<T>, now: number, options: OpenSelectOptions = {}): SelectState {
  if (options.unarmed === true) return { index: -1, openedAt: now, armed: false };
  const last = Math.max(0, prompt.options.length - 1);
  const index = Number.isInteger(prompt.initialIndex) ? Math.min(Math.max(prompt.initialIndex, 0), last) : 0;
  return { index, openedAt: now, armed: true };
}

/** The first arrow key on an unarmed prompt only shows the highlight: on the cancel option ("No") when there is one. */
function arm<T>(prompt: ChoicePrompt<T>, state: SelectState): SelectState {
  const cancel = prompt.options.findIndex((option) => option.value === prompt.cancelValue);
  return { ...state, armed: true, index: cancel >= 0 ? cancel : 0 };
}

const isCancelKey = (event: KeyEvent): boolean => event.type === "key" && (event.name === "escape" || (event.ctrl && event.name === "c"));
/** Esc gives the cancel value; Ctrl+C too, unless the prompt tells them apart (`interruptValue`). */
function cancelValueFor<T>(prompt: ChoicePrompt<T>, event: KeyEvent): T {
  const interrupted = event.type === "key" && event.ctrl && event.name === "c";
  return interrupted && prompt.interruptValue !== undefined ? prompt.interruptValue : prompt.cancelValue;
}

const isArrowKey = (event: KeyEvent): boolean =>
  event.type === "key" && (event.name === "up" || event.name === "down" || (event.ctrl && (event.name === "p" || event.name === "n")));

function chooseChar<T>(prompt: ChoicePrompt<T>, char: string): { readonly value: T } | undefined {
  const digit = Number.parseInt(char, 10);
  if (/^[1-9]$/.test(char) && digit <= Math.min(MAX_DIGIT, prompt.options.length)) {
    const option = prompt.options[digit - 1];
    if (option) return { value: option.value };
  }
  const extra = prompt.extraKeys?.[char];
  return extra === undefined ? undefined : { value: extra };
}

/**
 * Typed text. A guarded prompt (keyGuardMs set: permission prompts) takes only a lone answer key; any
 * other text means the user is typing a message, so the prompt goes unarmed and Enter or a digit later
 * in that message can't answer it. Other prompts answer with the first answer key in the text.
 */
function textKey<T>(prompt: ChoicePrompt<T>, state: SelectState, text: string): SelectStep<T> {
  if (prompt.keyGuardMs !== undefined) {
    const chosen = [...text].length === 1 ? chooseChar(prompt, text) : undefined;
    return chosen ? { state, chosen } : { state: { ...state, armed: false, index: -1 } };
  }
  for (const char of text) {
    const chosen = chooseChar(prompt, char);
    if (chosen) return { state, chosen };
  }
  return { state };
}

/** Applies one decoded key; `now` in ms. */
export function selectKey<T>(prompt: ChoicePrompt<T>, state: SelectState, event: KeyEvent, now: number): SelectStep<T> {
  // Unarmed, Esc cancels even inside the guard: "No" is the safe answer, and Esc is how a typing user stops.
  if (!state.armed && isCancelKey(event)) return { state, chosen: { value: cancelValueFor(prompt, event) } };
  if (now < state.openedAt + (prompt.keyGuardMs ?? 0)) return { state };
  if (event.type === "paste") return { state };
  if (!state.armed) return isArrowKey(event) ? { state: arm(prompt, state) } : { state };
  if (event.type === "text") return textKey(prompt, state, event.text);
  const last = Math.max(0, prompt.options.length - 1);
  if (isCancelKey(event)) return { state, chosen: { value: cancelValueFor(prompt, event) } };
  if (event.name === "up" || (event.ctrl && event.name === "p")) return { state: { ...state, index: Math.max(0, state.index - 1) } };
  if (event.name === "down" || (event.ctrl && event.name === "n")) return { state: { ...state, index: Math.min(last, state.index + 1) } };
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
export function selectEvents<T>(prompt: ChoicePrompt<T>, state: SelectState, events: readonly KeyEvent[], now: number): SelectStep<T> {
  let current = state;
  for (const event of events) {
    if (event.type === "paste") return { state: current };
    const step = selectKey(prompt, current, event, now);
    if (step.chosen) return step;
    current = step.state;
  }
  return { state: current };
}

export interface BoxOptions {
  readonly title?: SafeText;
  readonly lines: readonly SafeText[];
  /** Total width in cells, borders included (at least 5). */
  readonly width: number;
  readonly tone?: "normal" | "danger";
  readonly theme: Theme;
}

const SPACE = ui({ en: " ", es: " " });

/**
 * A rounded box; lines wrap losslessly (`wrapExact`) to the inside width and are padded so the
 * right border aligns. Lines already no wider than the inside are drawn as they are.
 */
export function drawBox(options: BoxOptions): SafeText[] {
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

/**
 * `› 1. label` (or `  1. label`) with a hanging indent, and the dim detail line under it. A label wraps
 * losslessly (`exact`: a permission prompt's option 2 quotes the command) or at word breaks (`words`: pickers).
 */
function optionRows(label: SafeText, detail: SafeText | undefined, number: number, selected: boolean, inner: number, theme: Theme, labelWrap: "exact" | "words"): SafeText[] {
  const marker = selected ? theme.style.accent(theme.glyph.prompt) : SPACE;
  const num = uiFormat({ en: "{n}. ", es: "{n}. " }, { n: number });
  const prefix = joinSafe([marker, SPACE, selected ? theme.style.accent(num) : theme.style.textMuted(num)]);
  const indent = spaces(textWidth(prefix));
  const shown = selected ? theme.style.bold(label) : label;
  const labelWidth = Math.max(1, inner - textWidth(prefix));
  const wrapped = labelWrap === "words" ? wrapText(shown, labelWidth) : wrapExact(shown, labelWidth, theme.style.textFaint(theme.glyph.gap));
  const labelRows = wrapped.map((row, i) => joinSafe([i === 0 ? prefix : indent, row]));
  const detailRows = detail === undefined ? [] : wrapText(theme.style.textMuted(detail), Math.max(1, inner - textWidth(indent))).map((row) => joinSafe([indent, row]));
  return [...labelRows, ...detailRows];
}

/** The dim heading over the first option of a group (`section` differs from the option before it); none otherwise. */
function sectionRows(section: SafeText | undefined, previous: SafeText | undefined, inner: number, theme: Theme): SafeText[] {
  if (section === undefined || section === previous) return [];
  return [joinSafe([spaces(2), theme.style.textFaint(truncateCells(section, Math.max(1, inner - 2), theme))])];
}

export interface SelectRenderOptions {
  /** Total width in cells (the live region gives `columns − 1`). */
  readonly width: number;
  readonly theme: Theme;
  /**
   * The most rows the box may take (the live region shows `rows − 1`). A list taller than that is
   * windowed around the highlighted option: the title, that option and the hint always stay.
   */
  readonly maxRows?: number;
}

export interface SelectView {
  readonly lines: SafeText[];
  /** The first option drawn; keep it in the state so the window only moves when the highlight leaves it. */
  readonly scroll: number;
}

const BLANK = ui({ en: "", es: "" });
/** With fewer options than this in view, only the highlighted option keeps its detail line. */
const MIN_WINDOW_OPTIONS = 3;

interface OptionRange {
  readonly start: number;
  /** Exclusive. */
  readonly end: number;
}

/**
 * The options [start, end) drawn in `budget` rows, one row kept for each "more" marker. The window
 * starts at `scroll` when the highlighted option is inside it and otherwise moves just enough to show it.
 */
function windowRange(heights: readonly number[], selected: number, scroll: number, budget: number): OptionRange {
  const count = heights.length;
  if (count === 0) return { start: 0, end: 0 };
  const anchor = Math.min(Math.max(selected, 0), count - 1);
  const used = (start: number, end: number): number =>
    heights.slice(start, end).reduce((total, height) => total + height, 0) + (start > 0 ? 1 : 0) + (end < count ? 1 : 0);
  const endFrom = (start: number): number => {
    let end = start + 1;
    while (end < count && used(start, end + 1) <= budget) end += 1;
    return end;
  };
  let start = Math.min(Math.max(Math.floor(scroll), 0), anchor);
  while (start < anchor && (endFrom(start) <= anchor || used(start, endFrom(start)) > budget)) start += 1;
  const end = endFrom(start);
  while (start > 0 && used(start - 1, end) <= budget) start -= 1;
  return { start, end };
}

const visibleOptions = (range: OptionRange): number => range.end - range.start;

function moreMarker(direction: "up" | "down", count: number, theme: Theme): SafeText {
  const text = direction === "up"
    ? uiFormat({ en: "↑ {n} more", es: "↑ {n} más" }, { n: count })
    : uiFormat({ en: "↓ {n} more", es: "↓ {n} más" }, { n: count });
  return joinSafe([spaces(2), theme.style.textMuted(text)]);
}

/** The select box and, when the list is windowed, where its window starts. */
export function renderSelectView<T>(prompt: ChoicePrompt<T>, state: SelectState, options: SelectRenderOptions): SelectView {
  const { theme } = options;
  const inner = Math.max(1, Math.floor(options.width) - 4);
  // A guarded prompt (permission prompts) may quote a command in a label: those wrap losslessly.
  const labelWrap = prompt.keyGuardMs === undefined ? "words" : "exact";
  // A section line belongs to the block of the option it heads, so the window counts it in that option's height.
  // With very little room (details off) section lines go too, like the detail lines.
  const blocks = (details: boolean): SafeText[][] => prompt.options.map((option, index) => [
    ...(details ? sectionRows(option.section, prompt.options[index - 1]?.section, inner, theme) : []),
    ...optionRows(option.label, details || index === state.index ? option.detail : undefined, index + 1, index === state.index, inner, theme, labelWrap),
  ]);
  const hint = prompt.hint === undefined ? [] : wrapText(theme.style.textMuted(prompt.hint), inner);
  const body = prompt.body.flatMap((line) => prompt.bodyWrap === "words" ? wrapText(line, inner) : wrapExact(line, inner, theme.style.textFaint(theme.glyph.gap)));
  const box = (rows: readonly SafeText[]): SafeText[] => drawBox({
    title: prompt.title,
    lines: [...body, ...(body.length > 0 && rows.length > 0 ? [BLANK] : []), ...rows, ...(hint.length > 0 ? [BLANK, ...hint] : [])],
    width: options.width,
    tone: prompt.tone,
    theme,
  });
  const full = blocks(true);
  const fixedRows = 2 + body.length + (body.length > 0 ? 1 : 0) + (hint.length > 0 ? hint.length + 1 : 0);
  const optionRowCount = full.reduce((total, block) => total + block.length, 0);
  if (options.maxRows === undefined || fixedRows + optionRowCount <= options.maxRows) return { lines: box(full.flat()), scroll: 0 };

  const budget = Math.max(1, Math.floor(options.maxRows) - fixedRows);
  const scroll = state.scroll ?? 0;
  const heights = (shown: readonly SafeText[][]): number[] => shown.map((block) => block.length);
  const roomy = windowRange(heights(full), state.index, scroll, budget);
  const shown = visibleOptions(roomy) >= MIN_WINDOW_OPTIONS ? full : blocks(false);
  const range = shown === full ? roomy : windowRange(heights(shown), state.index, scroll, budget);
  const hiddenBelow = shown.length - range.end;
  return {
    lines: box([
      ...(range.start > 0 ? [moreMarker("up", range.start, theme)] : []),
      ...shown.slice(range.start, range.end).flat(),
      ...(hiddenBelow > 0 ? [moreMarker("down", hiddenBelow, theme)] : []),
    ]),
    scroll: range.start,
  };
}

export function renderSelect<T>(prompt: ChoicePrompt<T>, state: SelectState, options: SelectRenderOptions): SafeText[] {
  return renderSelectView(prompt, state, options).lines;
}
