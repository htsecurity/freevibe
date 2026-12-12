import { EMPTY_SAFE, joinSafe, ui, uiFormat, type SafeText } from "../lib/safe-text.js";
import { stripTerminal } from "../lib/sanitize.js";
import type { KeyEvent } from "./keys.js";
import { matchesQuery, searchTokens } from "../agent/service/model-search.js";
import { drawBox } from "./select-list.js";
import { spaces, type Theme } from "./theme.js";
import { textWidth } from "./width.js";
import { truncateCells } from "./wrap.js";

export interface SearchChoiceItem<T> {
  readonly value: T;
  /** Primary display label (left side). */
  readonly label: SafeText;
  /** Right-aligned metadata badge (e.g. provider · context · price). */
  readonly right?: SafeText;
  /** Plain lowercase searchable text (name, id, provider, tags like free/cheap/chinese). */
  readonly searchText: string;
}

export interface SearchChoicePrompt<T> {
  readonly title: SafeText;
  readonly placeholder: SafeText;
  readonly items: readonly SearchChoiceItem<T>[];
  readonly cancelValue: T;
  readonly maxVisible?: number;
  /** Text already in the search bar when the list opens (e.g. "/modelo deepseek"). */
  readonly initialQuery?: string;
  /** Muted column titles drawn above the rows, aligned like a row. */
  readonly header?: { readonly label: SafeText; readonly right?: SafeText };
  /** The line shown when nothing matches the query (the caller sanitizes the query it quotes). */
  readonly emptyText?: (query: string) => SafeText;
}

export interface SearchSelectState {
  readonly query: string;
  readonly index: number;
  readonly scroll: number;
}

export interface SearchSelectStep<T> {
  readonly state: SearchSelectState;
  readonly chosen?: { readonly value: T };
}

export function openSearchSelect(initialQuery = ""): SearchSelectState {
  return { query: initialQuery.replace(/[\r\n\t]+/g, " ").trim(), index: 0, scroll: 0 };
}

export function filterSearchItems<T>(items: readonly SearchChoiceItem<T>[], query: string): readonly SearchChoiceItem<T>[] {
  if (searchTokens(query).length === 0) return items;
  return items.filter((item) => matchesQuery(item.searchText, query));
}

function clampScroll(index: number, scroll: number, visible: number, total: number): number {
  if (total <= visible) return 0;
  let next = scroll;
  if (index < next) next = index;
  else if (index >= next + visible) next = index - visible + 1;
  return Math.max(0, Math.min(total - visible, next));
}

export function searchSelectKey<T>(
  prompt: SearchChoicePrompt<T>,
  state: SearchSelectState,
  event: KeyEvent,
  visibleCount: number,
): SearchSelectStep<T> {
  const matches = filterSearchItems(prompt.items, state.query);
  const total = matches.length;
  const visible = Math.max(1, visibleCount);

  if (event.type === "paste") {
    const clean = event.text.replace(/[\r\n\t]+/g, " ").trim();
    if (!clean) return { state };
    return { state: { query: state.query + clean, index: 0, scroll: 0 } };
  }

  if (event.type === "text") {
    return { state: { query: state.query + event.text, index: 0, scroll: 0 } };
  }

  if (event.name === "escape" || (event.ctrl && event.name === "c")) {
    if (event.name === "escape" && state.query.length > 0) {
      return { state: { query: "", index: 0, scroll: 0 } };
    }
    return { state, chosen: { value: prompt.cancelValue } };
  }

  if (event.name === "backspace") {
    if (state.query.length === 0) return { state };
    return { state: { query: state.query.slice(0, -1), index: 0, scroll: 0 } };
  }

  if (event.ctrl && event.name === "u") {
    return { state: { query: "", index: 0, scroll: 0 } };
  }

  if (event.name === "space") {
    return { state: { query: `${state.query} `, index: 0, scroll: 0 } };
  }

  if (event.name === "enter" && !event.alt && !event.shift) {
    const picked = matches[state.index];
    return picked ? { state, chosen: { value: picked.value } } : { state };
  }

  if (total === 0) return { state };

  if (event.name === "down" || (event.ctrl && event.name === "n")) {
    const nextIdx = Math.min(total - 1, state.index + 1);
    return { state: { ...state, index: nextIdx, scroll: clampScroll(nextIdx, state.scroll, visible, total) } };
  }

  if (event.name === "up" || (event.ctrl && event.name === "p")) {
    const nextIdx = Math.max(0, state.index - 1);
    return { state: { ...state, index: nextIdx, scroll: clampScroll(nextIdx, state.scroll, visible, total) } };
  }

  if (event.name === "pagedown") {
    const nextIdx = Math.min(total - 1, state.index + visible);
    return { state: { ...state, index: nextIdx, scroll: clampScroll(nextIdx, state.scroll, visible, total) } };
  }

  if (event.name === "pageup") {
    const nextIdx = Math.max(0, state.index - visible);
    return { state: { ...state, index: nextIdx, scroll: clampScroll(nextIdx, state.scroll, visible, total) } };
  }

  return { state };
}

export function renderSearchSelect<T>(
  prompt: SearchChoicePrompt<T>,
  state: SearchSelectState,
  options: { readonly width: number; readonly maxRows: number; readonly theme: Theme },
): SafeText[] {
  const { theme } = options;
  const width = Math.max(24, Math.floor(options.width));
  const inner = width - 4;
  const matches = filterSearchItems(prompt.items, state.query);
  const headerRows = prompt.header ? 1 : 0;
  const maxVisible = Math.max(3, Math.min(prompt.maxVisible ?? 12, options.maxRows - 7 - headerRows));
  const scroll = clampScroll(state.index, state.scroll, maxVisible, matches.length);
  const slice = matches.slice(scroll, scroll + maxVisible);

  const searchBar = state.query.length > 0
    ? joinSafe([theme.style.accent(theme.glyph.prompt), spaces(1), theme.style.bold(stripTerminal(state.query)), theme.style.cursor(spaces(1))])
    : joinSafe([theme.style.accent(theme.glyph.prompt), spaces(1), theme.style.cursor(spaces(1)), theme.style.dim(truncateCells(prompt.placeholder, Math.max(4, inner - 4), theme))]);

  const row = (mark: SafeText, left: SafeText, right: SafeText): SafeText => {
    const prefix = joinSafe([mark, spaces(1)]);
    const rightW = textWidth(right);
    const leftMax = Math.max(8, inner - textWidth(prefix) - (rightW > 0 ? rightW + 2 : 0));
    const leftText = truncateCells(left, leftMax, theme);
    if (rightW === 0) return joinSafe([prefix, leftText]);
    const gap = Math.max(2, inner - textWidth(prefix) - textWidth(leftText) - rightW);
    return joinSafe([prefix, leftText, spaces(gap), right]);
  };
  const header = prompt.header ? [row(spaces(1), prompt.header.label, prompt.header.right ?? EMPTY_SAFE)] : [];
  const rows: SafeText[] = slice.length > 0
    ? slice.map((item, offset) => {
        const selected = scroll + offset === state.index;
        const mark = selected ? theme.style.accent(theme.glyph.prompt) : spaces(1);
        return row(mark, selected ? theme.style.bold(item.label) : item.label, item.right ?? EMPTY_SAFE);
      })
    : [joinSafe([spaces(2), theme.style.dim(prompt.emptyText?.(state.query)
        ?? ui({ en: "No matching models. Try: free, deepseek, qwen, claude, kimi...", es: "Sin resultados. Prueba: gratis, deepseek, qwen, claude, kimi, barato..." }))])];

  const rangeText = matches.length === 0
    ? uiFormat({ en: "0 of {t}", es: "0 de {t}" }, { t: prompt.items.length })
    : matches.length <= maxVisible
      ? uiFormat({ en: "{m} of {t}", es: "{m} de {t}" }, { m: matches.length, t: prompt.items.length })
      : uiFormat({ en: "{a}–{b} of {m}", es: "{a}–{b} de {m}" }, { a: scroll + 1, b: scroll + slice.length, m: matches.length });

  const hint = theme.style.dim(truncateCells(
    joinSafe([rangeText, ui({ en: " · ↑↓ move · Enter pick · Esc clear/close", es: " · ↑↓ mover · Enter elegir · Esc limpiar/cerrar" })]),
    inner,
    theme,
  ));

  return drawBox({
    title: prompt.title,
    lines: [searchBar, EMPTY_SAFE, ...header, ...rows, EMPTY_SAFE, hint],
    width,
    tone: "normal",
    theme,
  });
}
