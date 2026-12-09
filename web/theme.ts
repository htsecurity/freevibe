/**
 * Ajustes › General › Tema (web spec §5.6, §12 storage `freevibe.theme`): sistema, claro or oscuro, saved in
 * this browser only. "Sistema" removes the key and the `data-theme` attribute, so the stylesheets follow
 * `prefers-color-scheme`; claro or oscuro set `<html data-theme>`, which the token blocks honour over the
 * system's scheme. The browser's toolbar colour follows the choice too. The value read back is untrusted
 * (SC-23): anything else reads as "system".
 */
import { storageGet, storageRemove, storageSet } from "./storage.js";

export const THEME_KEY = "freevibe.theme";
export type ThemeChoice = "system" | "light" | "dark";
type Scheme = Exclude<ThemeChoice, "system">;

const SCHEMES: readonly Scheme[] = ["dark", "light"];

export function isThemeChoice(value: unknown): value is ThemeChoice {
  return value === "system" || value === "light" || value === "dark";
}

export function savedTheme(): ThemeChoice {
  const value = storageGet(THEME_KEY);
  return value === "light" || value === "dark" ? value : "system";
}

const themeMeta = (scheme: Scheme): HTMLMetaElement | null => document.querySelector<HTMLMetaElement>(`meta[name="theme-color"][media*="${scheme}"]`);

/** Each toolbar colour as the shell shipped it, kept on the tag so a later choice can go back to it. */
function shippedColour(scheme: Scheme): string | undefined {
  const meta = themeMeta(scheme);
  if (meta === null) return undefined;
  meta.dataset.shipped ??= meta.content;
  return meta.dataset.shipped;
}

/** Both media-bound theme-color tags carry the chosen scheme's colour, or their own for "system". */
function syncToolbar(choice: ThemeChoice): void {
  const colours = new Map(SCHEMES.map((scheme) => [scheme, shippedColour(scheme)] as const));
  for (const scheme of SCHEMES) {
    const meta = themeMeta(scheme);
    const colour = colours.get(choice === "system" ? scheme : choice);
    if (meta !== null && colour !== undefined) meta.content = colour;
  }
}

export function applyTheme(choice: ThemeChoice): void {
  const root = document.documentElement;
  if (choice === "system") delete root.dataset.theme;
  else root.dataset.theme = choice;
  syncToolbar(choice);
  for (const button of document.querySelectorAll<HTMLElement>("[data-theme-choice]")) button.setAttribute("aria-pressed", String(button.dataset.themeChoice === choice));
}

/** Saves and applies a choice; false when this browser's storage refused it (it still applies to this visit). */
export function chooseTheme(choice: ThemeChoice): boolean {
  applyTheme(choice);
  if (choice === "system") {
    storageRemove(THEME_KEY);
    return true;
  }
  return storageSet(THEME_KEY, choice);
}

/** Applies the saved choice, follows a choice made in another tab, and wires the General buttons. */
export function initTheme(): void {
  applyTheme(savedTheme());
  window.addEventListener("storage", (event) => {
    if (event.key === THEME_KEY || event.key === null) applyTheme(savedTheme());
  });
  document.addEventListener("click", (event) => {
    const button = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-theme-choice]") : null;
    if (button === null || !isThemeChoice(button.dataset.themeChoice)) return;
    const saved = chooseTheme(button.dataset.themeChoice);
    const note = document.getElementById("theme-note");
    if (note !== null) note.hidden = saved;
  });
}
