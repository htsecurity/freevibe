/**
 * The glyph set the controller picks for a line screen on this machine (theme.ts themeOptions): ASCII
 * in line mode on win32 or with FREEVIBE_ASCII=1, Unicode elsewhere. Tests that read the controller's
 * output build their expectations from it, so they hold on Windows CI too.
 */
import { ASCII_GLYPHS, UNICODE_GLYPHS, useAsciiGlyphs, type GlyphSet } from "../../src/tui/glyphs.js";

export const lineGlyphs = (): GlyphSet => (useAsciiGlyphs(process.env, process.platform, "line") ? ASCII_GLYPHS : UNICODE_GLYPHS);

/** A RegExp source with the glyph's own characters escaped (ASCII `*` or `+` would be operators). */
export const escapeGlyph = (glyph: string): string => glyph.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
