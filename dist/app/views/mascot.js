import { pixelArt } from "../../tui/theme.js";
/** The same FV silhouette as the SVG at a 16×12 terminal pixel grid. Preserve the existing
 * layout contract so a narrow terminal never loses the project name or a cost warning. */
export const MASCOT_PALETTE = Object.freeze({ "#": 231 });
const light = Object.freeze({ "#": 16 });
export const MASCOT_ART = Object.freeze([
    "....##########..",
    "...###########..",
    "..###########...",
    ".####...........",
    ".########...####",
    ".#######...####.",
    "#######...####..",
    "###......#####..",
    "##.####..####...",
    "#...########....",
    "#....######.....",
    "......####......",
]);
/** Cells across and rows down once drawn with half blocks (two pixel rows per text row). */
export const MASCOT_COLUMNS = 16;
export const MASCOT_ROWS = 6;
/** Cells a view needs to show the mark beside the welcome text: a 64-column terminal (views get columns − 1). */
export const MASCOT_MIN_WIDTH = 63;
const pixels = (palette) => MASCOT_ART.map((row) => [...row].map((symbol) => palette[symbol]));
const whiteOnDark = pixels(MASCOT_PALETTE);
const blackOnLight = pixels(light);
/** Only with colour, Unicode glyphs and room: NO_COLOR, FREEVIBE_ASCII and narrow terminals keep the text-only welcome. */
export function showMascot(ctx) {
    return ctx.theme.options.color && !ctx.theme.options.ascii && ctx.width >= MASCOT_MIN_WIDTH;
}
/** The mark as MASCOT_ROWS rows of exactly MASCOT_COLUMNS cells. */
export function mascotLines(theme) {
    return pixelArt(theme.options.palette === "light" ? blackOnLight : whiteOnDark, theme);
}
