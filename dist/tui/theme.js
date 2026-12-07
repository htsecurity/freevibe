import { trustAsSafeText } from "../lib/safe-text.js";
import { ASCII_GLYPHS, HALF_BLOCK_LOWER, HALF_BLOCK_UPPER, SPINNER_ASCII, SPINNER_UNICODE, UNICODE_GLYPHS, useAsciiGlyphs } from "./glyphs.js";
import { escapeLength } from "./width.js";
/** NO_COLOR wins, then FORCE_COLOR (not "0"), then a TTY whose TERM is not dumb. */
export function themeOptions(environment) {
    const { env, platform, isTTY, mode } = environment;
    const ascii = useAsciiGlyphs(env, platform, mode);
    if (env.NO_COLOR !== undefined)
        return { color: false, ascii };
    if (env.FORCE_COLOR !== undefined)
        return { color: env.FORCE_COLOR !== "0", ascii };
    return { color: isTTY && env.TERM !== "dumb", ascii };
}
/** The palette as SGR parameters (one accent; every other colour has a meaning). */
export const PALETTE = Object.freeze({
    /** Brand purple #af5fff (xterm-256 135). */
    accent: "38;5;135",
    textMuted: "38;5;245",
    textFaint: "38;5;240",
    success: "38;5;114",
    warning: "38;5;179",
    danger: "38;5;203",
    info: "38;5;75",
    code: "38;5;152",
    diffAddBg: "48;5;22",
    diffDelBg: "48;5;52",
});
const identity = (text) => text;
/**
 * A style that survives nesting: an inner close of the same attribute (or a full reset) inside the
 * text re-opens this style right after, so `muted("a " + accent("b") + " c")` keeps " c" muted.
 */
const sgr = (open, close, enabled) => {
    if (!enabled)
        return identity;
    const start = `\u001b[${open}m`;
    const end = `\u001b[${close}m`;
    const reset = "\u001b[0m";
    return (text) => {
        const reopened = text.includes("\u001b") ? text.replaceAll(end, `${end}${start}`).replaceAll(reset, `${reset}${start}`) : text;
        return trustAsSafeText(`${start}${reopened}${end}`);
    };
};
function mintAll(table) {
    const entries = Object.entries(table);
    return Object.freeze(Object.fromEntries(entries.map(([name, value]) => [name, trustAsSafeText(value)])));
}
export function createTheme(options) {
    const on = options.color;
    const fg = (code) => sgr(code, "39", on);
    const bg = (code) => sgr(code, "49", on);
    const textMuted = fg(PALETTE.textMuted);
    const textFaint = fg(PALETTE.textFaint);
    const success = fg(PALETTE.success);
    const warning = fg(PALETTE.warning);
    const danger = fg(PALETTE.danger);
    const info = fg(PALETTE.info);
    const style = Object.freeze({
        bold: sgr("1", "22", on),
        italic: sgr("3", "23", on),
        accent: fg(PALETTE.accent),
        text: identity,
        textMuted,
        textFaint,
        success,
        warning,
        danger,
        info,
        code: fg(PALETTE.code),
        diffAddBg: bg(PALETTE.diffAddBg),
        diffDelBg: bg(PALETTE.diffDelBg),
        cursor: sgr("7", "27", true),
        dim: textMuted,
        red: danger,
        green: success,
        yellow: warning,
        cyan: info,
        gray: textFaint,
        border: textFaint,
        muted: textMuted,
        violet: info,
        blue: info,
    });
    const glyph = mintAll(options.ascii ? ASCII_GLYPHS : UNICODE_GLYPHS);
    const spinner = Object.freeze((options.ascii ? SPINNER_ASCII : SPINNER_UNICODE).map((frame) => trustAsSafeText(frame)));
    return Object.freeze({ options: Object.freeze({ ...options }), style, glyph, spinner });
}
const colourIndex = (pixel) => pixel !== undefined && Number.isInteger(pixel) && pixel >= 0 && pixel <= 255 ? pixel : undefined;
/** Two stacked pixels as one cell; each cell closes its own colours so nothing bleeds past it. */
function halfBlockCell(top, bottom) {
    const upper = colourIndex(top);
    const lower = colourIndex(bottom);
    if (upper !== undefined && lower !== undefined)
        return `\u001b[38;5;${upper};48;5;${lower}m${HALF_BLOCK_UPPER}\u001b[39;49m`;
    if (upper !== undefined)
        return `\u001b[38;5;${upper}m${HALF_BLOCK_UPPER}\u001b[39m`;
    if (lower !== undefined)
        return `\u001b[38;5;${lower}m${HALF_BLOCK_LOWER}\u001b[39m`;
    return " ";
}
/**
 * Raw 256-colour pixel art, two pixel rows per text row: ▀ with fg = top and bg = bottom, ▄ with
 * fg = bottom when only the bottom is set, ▀ fg-only when only the top is set, a space when both are
 * transparent. Indexes outside 0–255 are transparent. Blank without colour (callers hide it then).
 */
export function pixelArt(pixels, theme) {
    return Array.from({ length: Math.ceil(pixels.length / 2) }, (_, row) => {
        const top = pixels[row * 2] ?? [];
        const bottom = pixels[row * 2 + 1] ?? [];
        const width = Math.max(top.length, bottom.length);
        const cells = Array.from({ length: width }, (__, x) => (theme.options.color ? halfBlockCell(top[x], bottom[x]) : " "));
        return trustAsSafeText(cells.join(""));
    });
}
/** Resets every SGR attribute; wrap.ts closes a styled row with it. */
export const SGR_RESET = trustAsSafeText("\u001b[0m");
const whole = (n) => (Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0);
const EMPTY = trustAsSafeText("");
/**
 * The terminal control sequences the rich engine writes (terminal.ts, live-region.ts). They are
 * SafeText minted here from constants and numbers, so the one write path takes SafeText only and
 * there is no second brand a cast could forge past the SafeText scan.
 */
export const control = Object.freeze({
    /** Cursor up `n` rows; nothing for 0 (CSI 0 A would move one row). */
    up: (n) => (whole(n) > 0 ? trustAsSafeText(`\u001b[${whole(n)}A`) : EMPTY),
    carriageReturn: trustAsSafeText("\r"),
    newline: trustAsSafeText("\r\n"),
    eraseDown: trustAsSafeText("\u001b[J"),
    eraseLine: trustAsSafeText("\u001b[2K"),
    /** Ctrl+L: clears the screen and homes the cursor; the scrollback is kept. */
    clearScreen: trustAsSafeText("\u001b[2J\u001b[H"),
    syncStart: trustAsSafeText("\u001b[?2026h"),
    syncEnd: trustAsSafeText("\u001b[?2026l"),
    pasteOn: trustAsSafeText("\u001b[?2004h"),
    pasteOff: trustAsSafeText("\u001b[?2004l"),
    cursorHide: trustAsSafeText("\u001b[?25l"),
    cursorShow: trustAsSafeText("\u001b[?25h"),
});
const isHigh = (code) => code >= 0xd800 && code <= 0xdbff;
const isLow = (code) => code >= 0xdc00 && code <= 0xdfff;
function escapeRanges(text) {
    const starts = [];
    const ends = [];
    for (let at = text.indexOf("\u001b"); at !== -1; at = text.indexOf("\u001b", ends.at(-1))) {
        starts.push(at);
        ends.push(at + escapeLength(text, at));
    }
    return { text, starts, ends };
}
/**
 * The ranges of the last text cut. Callers cut one text many times in a row (splitLines, wrap), so
 * scanning it once keeps those loops linear instead of rescanning from 0 at every cut.
 */
let lastRanges = escapeRanges("");
function rangesOf(text) {
    if (lastRanges.text !== text)
        lastRanges = escapeRanges(text);
    return lastRanges;
}
/** True when `index` is a place the text may be cut: not inside an escape sequence or surrogate pair. */
function isBoundary(text, index) {
    if (index === 0 || index === text.length)
        return true;
    if (isHigh(text.charCodeAt(index - 1)) && isLow(text.charCodeAt(index)))
        return false;
    const { starts, ends } = rangesOf(text);
    // The last sequence starting before `index` is the only one that can contain it.
    let low = 0;
    let high = starts.length - 1;
    let found = -1;
    while (low <= high) {
        const mid = (low + high) >> 1;
        if ((starts[mid] ?? Number.POSITIVE_INFINITY) < index) {
            found = mid;
            low = mid + 1;
        }
        else
            high = mid - 1;
    }
    return found === -1 || index >= (ends[found] ?? 0);
}
/**
 * The part of a SafeText between two cut points. Throws RangeError when a cut is out of range or
 * falls inside an escape sequence or a surrogate pair, so a slice never carries half a sequence.
 */
export function safeSlice(text, start, end = text.length) {
    const valid = Number.isInteger(start) && Number.isInteger(end) && start >= 0 && start <= end && end <= text.length;
    if (!valid || !isBoundary(text, start) || !isBoundary(text, end)) {
        throw new RangeError(`safeSlice: [${start}, ${end}) is not a safe cut of a ${text.length}-unit text`);
    }
    return trustAsSafeText(text.slice(start, end));
}
/** Tabs become two spaces (§7.5), so every cell is predictable. */
export function expandTabs(text) {
    return text.includes("\t") ? trustAsSafeText(text.replaceAll("\t", "  ")) : text;
}
/** `count` spaces (none for zero, negative or non-finite counts). */
export function spaces(count) {
    return trustAsSafeText(" ".repeat(whole(count)));
}
/** A glyph repeated `count` times (rules and box borders). */
export function repeatGlyph(glyph, count) {
    return trustAsSafeText(glyph.repeat(whole(count)));
}
/** A clean hairline horizontal divider across `width` cells. */
export function rule(width, theme) {
    return theme.style.textFaint(repeatGlyph(theme.glyph.horizontal, Math.max(1, width)));
}
