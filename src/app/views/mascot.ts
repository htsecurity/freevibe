import type { SafeText } from "../../lib/safe-text.js";
import { pixelArt, type Pixel, type Theme } from "../../tui/theme.js";
import type { ViewContext } from "./format.js";

/**
 * The welcome mascot: a hand-drawn 16×12 pixel capybara in a purple suit (freevibe-launch
 * mascot/pixel.py). Kept as data, never computed from an image; theme.ts turns it into half blocks,
 * so this view holds no SGR of its own.
 */

/** xterm-256 colour per symbol; '.' is transparent (the terminal background). */
export const MASCOT_PALETTE: Readonly<Record<string, number>> = Object.freeze({
  o: 52, // outline / darkest brown  #5f0000
  e: 95, // ear inner / snout shade  #875f5f
  f: 130, // fur                     #af5f00
  h: 173, // fur highlight           #d7875f
  s: 95, // snout                    #875f5f
  k: 233, // eye / nostril           #121212
  w: 255, // eye glint               #eeeeee
  p: 54, // suit                     #5f0087
  l: 92, // lapel                    #8700d7
  c: 230, // shirt                   #ffffd7
  t: 89, // tie                      #87005f
});

export const MASCOT_ART: readonly string[] = Object.freeze([
  "...oo....oo.....",
  "..oeeo..oeeo....",
  "..offfoooffffo..",
  ".offffffffffffo.",
  "offffffffkwffffo",
  "offffffffkkfssso",
  "offffffffffsskso",
  "offffffffffsssso",
  ".offffffffosssso",
  "..offffffffoooo.",
  "..ppllcttcllpp..",
  ".pppplcttclpppp.",
]);

/** Cells across and rows down once drawn with half blocks (two pixel rows per text row). */
export const MASCOT_COLUMNS = 16;
export const MASCOT_ROWS = 6;
/** Cells a view needs to show the mascot beside the welcome text: a 64-column terminal (views get columns − 1). */
export const MASCOT_MIN_WIDTH = 63;

const pixels: readonly (readonly Pixel[])[] = MASCOT_ART.map((row) => [...row].map((symbol) => MASCOT_PALETTE[symbol]));

/** Only with colour, Unicode glyphs and room: NO_COLOR, FREEVIBE_ASCII and narrow terminals keep the text-only welcome. */
export function showMascot(ctx: ViewContext): boolean {
  return ctx.theme.options.color && !ctx.theme.options.ascii && ctx.width >= MASCOT_MIN_WIDTH;
}

/** The mascot as MASCOT_ROWS rows of exactly MASCOT_COLUMNS cells. */
export function mascotLines(theme: Theme): SafeText[] {
  return pixelArt(pixels, theme);
}
