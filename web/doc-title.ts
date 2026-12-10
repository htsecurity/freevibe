/** The browser tab's title (a2#9): the view or the project first, then the product. Pure, no DOM. */
const BRAND = "freevibe";
/** A folder name can be very long; a tab shows about this much anyway. */
const PART_MAX = 80;

/** `part` is the page's own name; without one the tab keeps the product's title (`fallback`). */
export function docTitleOf(part: string | undefined, fallback: string): string {
  const name = part?.trim() ?? "";
  if (name === "") return fallback;
  const chars = [...name];
  const shown = chars.length > PART_MAX ? `${chars.slice(0, PART_MAX - 1).join("")}…` : name;
  return `${shown} · ${BRAND}`;
}
