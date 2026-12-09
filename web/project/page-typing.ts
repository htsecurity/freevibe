/**
 * Typing anywhere on the page, for the hub card host (web spec §5.4 rule 1, S5-R2-01): a hub card can open
 * on any page while the user writes in the project composer, Chat rápido, Comparar or a settings field, so
 * the source is the focused text field and the last text input outside the hub cards, not one composer.
 * The sign-in code field is not typing ahead (S5-R3-02): the card it leads to is the one the user asked for.
 * ↑↓ from a text field or from the page itself reach the card (the composer rule, page-wide); a control
 * that uses arrows itself (a select, a list, a radio) keeps them.
 */
import type { TypingSource } from "./cards.js";

const TEXT_INPUT_TYPES = new Set(["text", "search", "url", "email", "tel", "password", ""]);
/** Fields whose text is not a message the user is writing. */
const NOT_TYPING = '[data-page="entrar"]';
/** Elements that use ↑↓ themselves. */
const ARROW_CONTROLS = "select, input, [contenteditable], [role=listbox], [role=option], [role=combobox][aria-expanded=true], [role=slider], [role=menu], [role=menuitem], [role=radio], [role=radiogroup], [role=tab], [role=tablist], [role=tree], [role=grid]";

function isTextField(target: EventTarget | null): target is HTMLInputElement | HTMLTextAreaElement {
  if (target instanceof HTMLTextAreaElement) return true;
  return target instanceof HTMLInputElement && TEXT_INPUT_TYPES.has(target.type);
}

/** A text field with an open suggestion list (the `@` files) leaves ↑↓ to that list. */
const listOpen = (field: HTMLElement): boolean => field.getAttribute("aria-expanded") === "true";

/** A typing source over the whole page; text inside `excluded` (the hub card region) does not count. */
export function pageTypingSource(excluded: HTMLElement): TypingSource {
  let typedAt: number | undefined;
  const outside = (target: EventTarget | null): target is Node => target instanceof Node && !excluded.contains(target);
  const typing = (target: EventTarget | null): target is HTMLInputElement | HTMLTextAreaElement => isTextField(target) && outside(target) && target.closest(NOT_TYPING) === null;
  document.addEventListener("input", (event) => {
    if (typing(event.target)) typedAt = performance.now();
  }, true);
  return {
    composerText: () => {
      const active = document.activeElement;
      return typing(active) ? active.value : "";
    },
    lastTypedAt: () => typedAt,
    noteTyped: () => {
      typedAt = performance.now();
    },
    composer: () => undefined,
    arrowsFrom: (target) => {
      if (isTextField(target)) return outside(target) && !listOpen(target);
      if (!(target instanceof Element)) return true;
      return outside(target) && target.closest(ARROW_CONTROLS) === null;
    },
  };
}
