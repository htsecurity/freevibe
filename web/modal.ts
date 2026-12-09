/**
 * What `aria-modal="true"` promises (WAI-ARIA dialog pattern): while a modal is open everything outside it
 * is inert (no focus, no click, hidden from assistive tech), and Tab / Shift+Tab cycle through the dialog's
 * own controls. The caller closes it on Escape and gives focus back to the control that opened it.
 */

const FOCUSABLE = "button, [href], input, select, textarea, [tabindex]:not([tabindex='-1'])";

/** `root`'s ancestors up to (not including) <body>, nearest first. */
function ancestors(root: HTMLElement): readonly HTMLElement[] {
  const parent = root.parentElement;
  if (parent === null || root === document.body) return [];
  return [root, ...ancestors(parent)];
}

/** Makes every element outside `root` inert (those not inert already); returns the undo. */
export function holdModal(root: HTMLElement): () => void {
  const outside = ancestors(root).flatMap((node) => [...(node.parentElement?.children ?? [])]
    .filter((sibling): sibling is HTMLElement => sibling !== node && sibling instanceof HTMLElement && !sibling.inert));
  for (const node of outside) node.inert = true;
  return () => {
    for (const node of outside) node.inert = false;
  };
}

/** The controls Tab can reach inside `root` now (visible, enabled). */
function focusables(root: HTMLElement): readonly HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)]
    .filter((node) => !node.hasAttribute("disabled") && node.getClientRects().length > 0);
}

/** Tab past the last control goes to the first, Shift+Tab before the first to the last. */
export function keepTabInside(root: HTMLElement, event: KeyboardEvent): void {
  if (event.key !== "Tab") return;
  const items = focusables(root);
  const first = items[0];
  const last = items.at(-1);
  if (first === undefined || last === undefined) return;
  const active = document.activeElement;
  const inside = active instanceof HTMLElement && root.contains(active);
  if (event.shiftKey && (!inside || active === first)) {
    last.focus();
    event.preventDefault();
  } else if (!event.shiftKey && (!inside || active === last)) {
    first.focus();
    event.preventDefault();
  }
}
