/** The browser tab's title (a2#9): the view or the project first, then the product. Pure, no DOM. */
const BRAND = "freevibe";

/** Short names in the interface only. Never change API or package versions. */
export function displayVersion(version: string): string {
  return version.replace(/^(\d+\.\d+)\.0$/u, "$1");
}

/** A folder name can be very long; a tab shows about this much anyway. */
const PART_MAX = 80;

/** `part` is the page's own name; without one the tab keeps the product's title (`fallback`). */
export function docTitleOf(part: string | undefined, fallback: string, desktopVersion?: string): string {
  const name = part?.trim() ?? "";
  const product = desktopVersion ? `FreeVibe ${displayVersion(desktopVersion)}` : BRAND;
  if (name === "") return desktopVersion ? product : fallback;
  const chars = [...name];
  const shown = chars.length > PART_MAX ? `${chars.slice(0, PART_MAX - 1).join("")}…` : name;
  return `${shown} · ${product}`;
}
