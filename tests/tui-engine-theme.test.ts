import { describe, expect, it } from "vitest";
import { stripTerminal } from "../src/lib/sanitize.js";
import { joinSafe, ui } from "../src/lib/safe-text.js";
import { ASCII_GLYPHS, SPINNER_ASCII, SPINNER_UNICODE, UNICODE_GLYPHS, useAsciiGlyphs } from "../src/tui/glyphs.js";
import { createTheme, expandTabs, safeSlice, spaces, themeOptions } from "../src/tui/theme.js";
import { codePointWidth, escapeLength, textWidth } from "../src/tui/width.js";
import { splitLines } from "../src/tui/wrap.js";
import { FUZZ_SEED, prng } from "./helpers/terminal-fuzz.js";
import { fastestRun } from "./helpers/timing.js";

const SPEC_GLYPHS = ["✓", "✗", "!", "›", "●", "○", "↪", "│", "─", "╭", "╮", "╰", "╯", "✻", "⎿", "█", "░", "→", "⇧", "⏵"];

describe("glyphs (§7.1)", () => {
  it("uses only the spec's glyphs, each one cell wide, plus Braille spinner frames", () => {
    for (const glyph of SPEC_GLYPHS) expect(Object.values(UNICODE_GLYPHS)).toContain(glyph);
    for (const frame of SPINNER_UNICODE) expect(frame.codePointAt(0)).toBeGreaterThanOrEqual(0x2800);
    for (const frame of SPINNER_UNICODE) expect(frame.codePointAt(0)).toBeLessThanOrEqual(0x28ff);
    expect(Object.values(UNICODE_GLYPHS).join("")).not.toMatch(/[\u26a0\p{Emoji_Presentation}]/u);
    for (const glyph of Object.values(UNICODE_GLYPHS)) expect(codePointWidth(glyph.codePointAt(0) ?? 0)).toBe(1);
  });

  it("has a printable-ASCII fallback for every glyph and frame", () => {
    expect(Object.keys(ASCII_GLYPHS).sort()).toEqual(Object.keys(UNICODE_GLYPHS).sort());
    for (const glyph of [...Object.values(ASCII_GLYPHS), ...SPINNER_ASCII]) expect(glyph).toMatch(/^[\x20-\x7e]+$/);
  });

  it("falls back to ASCII in line mode on win32 or with FREEVIBE_ASCII=1", () => {
    expect(useAsciiGlyphs({}, "darwin", "rich")).toBe(false);
    expect(useAsciiGlyphs({}, "win32", "rich")).toBe(false);
    expect(useAsciiGlyphs({}, "win32", "line")).toBe(true);
    expect(useAsciiGlyphs({}, "linux", "line")).toBe(false);
    expect(useAsciiGlyphs({ FREEVIBE_ASCII: "1" }, "darwin", "rich")).toBe(true);
  });
});

describe("glyphs: automatic ASCII fallback for terminals that cannot show UTF-8", () => {
  it("uses ASCII when the locale is set and is not UTF-8", () => {
    expect(useAsciiGlyphs({ LANG: "C" }, "darwin", "rich")).toBe(true);
    expect(useAsciiGlyphs({ LANG: "POSIX" }, "linux", "rich")).toBe(true);
    expect(useAsciiGlyphs({ LANG: "es_ES.ISO8859-1" }, "linux", "rich")).toBe(true);
    expect(useAsciiGlyphs({ LC_ALL: "C", LANG: "en_US.UTF-8" }, "darwin", "rich")).toBe(true);
    expect(useAsciiGlyphs({ LC_CTYPE: "C", LANG: "en_US.UTF-8" }, "darwin", "line")).toBe(true);
  });

  it("keeps Unicode for a UTF-8 locale, and when no locale variable is set at all", () => {
    expect(useAsciiGlyphs({ LANG: "en_US.UTF-8" }, "darwin", "rich")).toBe(false);
    expect(useAsciiGlyphs({ LANG: "es_ES.utf8" }, "linux", "rich")).toBe(false);
    expect(useAsciiGlyphs({ LC_ALL: "C.UTF-8", LANG: "C" }, "linux", "rich")).toBe(false);
    expect(useAsciiGlyphs({ LC_ALL: "", LC_CTYPE: "", LANG: "es_ES.UTF-8" }, "linux", "rich")).toBe(false);
    expect(useAsciiGlyphs({}, "darwin", "rich")).toBe(false);
  });

  it("uses ASCII on TERM=dumb and on the Linux console", () => {
    expect(useAsciiGlyphs({ TERM: "dumb", LANG: "en_US.UTF-8" }, "darwin", "line")).toBe(true);
    expect(useAsciiGlyphs({ TERM: "linux", LANG: "en_US.UTF-8" }, "linux", "rich")).toBe(true);
    expect(useAsciiGlyphs({ TERM: "xterm-256color", LANG: "en_US.UTF-8" }, "linux", "rich")).toBe(false);
    expect(themeOptions({ env: { LANG: "C" }, platform: "darwin", isTTY: true, mode: "rich" }).ascii).toBe(true);
  });
});

describe("theme", () => {
  it("honours NO_COLOR, FORCE_COLOR, TERM=dumb and the TTY", () => {
    expect(themeOptions({ env: {}, platform: "darwin", isTTY: true, mode: "rich" }).color).toBe(true);
    expect(themeOptions({ env: {}, platform: "darwin", isTTY: false, mode: "rich" }).color).toBe(false);
    expect(themeOptions({ env: { NO_COLOR: "1" }, platform: "darwin", isTTY: true, mode: "rich" }).color).toBe(false);
    expect(themeOptions({ env: { FORCE_COLOR: "1" }, platform: "darwin", isTTY: false, mode: "rich" }).color).toBe(true);
    expect(themeOptions({ env: { FORCE_COLOR: "0" }, platform: "darwin", isTTY: true, mode: "rich" }).color).toBe(false);
    expect(themeOptions({ env: { TERM: "dumb" }, platform: "darwin", isTTY: true, mode: "rich" }).color).toBe(false);
    expect(themeOptions({ env: {}, platform: "win32", isTTY: true, mode: "line" }).ascii).toBe(true);
  });

  it("ignores an empty NO_COLOR, as the NO_COLOR convention says", () => {
    expect(themeOptions({ env: { NO_COLOR: "" }, platform: "darwin", isTTY: true, mode: "rich" }).color).toBe(true);
    expect(themeOptions({ env: { NO_COLOR: "", FORCE_COLOR: "0" }, platform: "darwin", isTTY: true, mode: "rich" }).color).toBe(false);
  });

  it("styles with SGR only when colour is on; the cursor is always drawn", () => {
    const text = stripTerminal("hola");
    expect(createTheme({ color: true, ascii: false }).style.bold(text)).toBe("\x1b[1mhola\x1b[22m");
    expect(createTheme({ color: false, ascii: false }).style.bold(text)).toBe("hola");
    expect(createTheme({ color: false, ascii: false }).style.cursor(text)).toBe("\x1b[7mhola\x1b[27m");
  });

  it("has one accent and semantic tokens on the 256-colour palette; old colour names are aliases", () => {
    const { style } = createTheme({ color: true, ascii: false });
    const t = stripTerminal("x");
    expect(style.accent(t)).toBe("\x1b[38;5;135mx\x1b[39m");
    expect(style.text(t)).toBe("x");
    expect(style.textMuted(t)).toBe("\x1b[38;5;245mx\x1b[39m");
    expect(style.textFaint(t)).toBe("\x1b[38;5;244mx\x1b[39m");
    expect(style.success(t)).toBe("\x1b[38;5;114mx\x1b[39m");
    expect(style.warning(t)).toBe("\x1b[38;5;179mx\x1b[39m");
    expect(style.danger(t)).toBe("\x1b[38;5;203mx\x1b[39m");
    expect(style.info(t)).toBe("\x1b[38;5;75mx\x1b[39m");
    expect(style.code(t)).toBe("\x1b[38;5;152mx\x1b[39m");
    expect(style.diffAddBg(t)).toBe("\x1b[38;5;231;48;5;22mx\x1b[39;49m");
    expect(style.diffDelBg(t)).toBe("\x1b[38;5;231;48;5;52mx\x1b[39;49m");
    expect(style.green).toBe(style.success);
    expect(style.red).toBe(style.danger);
    expect(style.yellow).toBe(style.warning);
    expect(style.dim).toBe(style.textMuted);
    expect(style.border).toBe(style.textFaint);
    expect(style.cyan).toBe(style.info);
  });

  it("re-opens the outer style after an inner close, so nested colours never leak or drop", () => {
    const { style } = createTheme({ color: true, ascii: false });
    const nested = style.textMuted(joinSafe([stripTerminal("a "), style.accent(stripTerminal("b")), stripTerminal(" c")]));
    expect(nested).toBe("\x1b[38;5;245ma \x1b[38;5;135mb\x1b[39m\x1b[38;5;245m c\x1b[39m");
    const intensity = style.bold(joinSafe([stripTerminal("a"), style.bold(stripTerminal("b")), stripTerminal("c")]));
    expect(intensity.endsWith("b\x1b[22m\x1b[1mc\x1b[22m")).toBe(true);
    expect(createTheme({ color: false, ascii: false }).style.textMuted(nested)).toBe(nested);
  });

  it("exposes glyphs and spinner frames as SafeText for the chosen set", () => {
    expect(createTheme({ color: false, ascii: false }).glyph.ok).toBe("✓");
    expect(createTheme({ color: false, ascii: true }).glyph.ok).toBe(ASCII_GLYPHS.ok);
    expect(createTheme({ color: false, ascii: true }).spinner).toEqual(SPINNER_ASCII);
  });
});

describe("safe text operations (the only SafeText minting in src/tui)", () => {
  const styled = createTheme({ color: true, ascii: false }).style.info(stripTerminal("abc"));

  it("slices only on boundaries outside escape sequences and surrogate pairs", () => {
    expect(safeSlice(styled, 0, 10)).toBe("\x1b[38;5;75m");
    expect(safeSlice(styled, 10, 13)).toBe("abc");
    expect(() => safeSlice(styled, 2, 11)).toThrow(RangeError);
    expect(() => safeSlice(stripTerminal("😀"), 0, 1)).toThrow(RangeError);
    expect(() => safeSlice(styled, 9, 99)).toThrow(RangeError);
  });

  it("expands tabs and builds padding", () => {
    expect(expandTabs(stripTerminal("a\tb"))).toBe("a  b");
    expect(spaces(3)).toBe("   ");
    expect(spaces(-2)).toBe("");
    expect(textWidth(spaces(5))).toBe(5);
  });

  it("keeps ui() strings intact", () => {
    expect(safeSlice(ui({ en: "Usage", es: "Uso" }), 0, 1).length).toBe(1);
  });
});

/** The cut rule as first written (rescans from index 0): the oracle for the cached version. */
function oracleBoundary(text: string, index: number): boolean {
  if (index === 0 || index === text.length) return true;
  const high = text.charCodeAt(index - 1);
  const low = text.charCodeAt(index);
  if (high >= 0xd800 && high <= 0xdbff && low >= 0xdc00 && low <= 0xdfff) return false;
  let at = text.indexOf("\x1b");
  while (at !== -1 && at < index) {
    const end = at + escapeLength(text, at);
    if (index < end) return false;
    at = text.indexOf("\x1b", end);
  }
  return true;
}

describe("safeSlice is linear and agrees with the original cut rule", () => {
  const theme = createTheme({ color: true, ascii: false });

  it("accepts and refuses exactly the cuts the original rule did (seeded styled text)", () => {
    const random = prng(FUZZ_SEED);
    const styles = [theme.style.bold, theme.style.cyan, theme.style.dim, (t: ReturnType<typeof stripTerminal>) => t];
    for (let round = 0; round < 200; round += 1) {
      const parts = Array.from({ length: 1 + Math.floor(random() * 5) }, () => {
        const style = styles[Math.floor(random() * styles.length)] ?? styles[0];
        return style ? style(stripTerminal(["ab", "😀", "日", "\n", "e\u0301"][Math.floor(random() * 5)] ?? "")) : stripTerminal("");
      });
      const text = joinSafe(parts);
      for (let index = 0; index <= text.length; index += 1) {
        const ok = (() => {
          try {
            safeSlice(text, index);
            safeSlice(text, 0, index);
            return true;
          } catch {
            return false;
          }
        })();
        expect(ok, `${JSON.stringify(text)} at ${index}`).toBe(oracleBoundary(text, index));
      }
    }
  });

  it.each([
    ["plain", stripTerminal("una línea normal de texto con palabras\n".repeat(52_000))],
    ["styled at the start", joinSafe([theme.style.bold(stripTerminal("x")), stripTerminal("línea\n".repeat(350_000))])],
    ["densely styled", joinSafe(Array.from({ length: 40_000 }, () => theme.style.cyan(stripTerminal("código y\nmás texto aquí ok\n"))))],
  ])("splits 2 MB of %s text into lines quickly", async (_name, text) => {
    expect(text.length).toBeGreaterThan(1_000_000);
    // CPU time, the fastest of up to three runs: a busy machine's queue is not quadratic time (helpers/timing.ts).
    const timed = await fastestRun(() => splitLines(text), 250);
    expect(timed.ms).toBeLessThan(250);
    expect(timed.result.length).toBeGreaterThan(40_000);
  });
});
