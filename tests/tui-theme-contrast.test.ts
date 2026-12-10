import { describe, expect, it } from "vitest";
import { stripTerminal } from "../src/lib/sanitize.js";
import { joinSafe } from "../src/lib/safe-text.js";
import { wrapText } from "../src/tui/wrap.js";
import {
  createTheme, isThemeChoice, PALETTE, PALETTE_DARK, PALETTE_HIGH_CONTRAST, PALETTE_LIGHT, PALETTES, paletteFromColorFgBg, resolvePalette, sgrClose,
  themeChoice, themeOptions, withSavedTheme, type Palette,
} from "../src/tui/theme.js";

type Rgb = readonly [number, number, number];

const BASIC: readonly Rgb[] = [
  [0, 0, 0], [128, 0, 0], [0, 128, 0], [128, 128, 0], [0, 0, 128], [128, 0, 128], [0, 128, 128], [192, 192, 192],
  [128, 128, 128], [255, 0, 0], [0, 255, 0], [255, 255, 0], [0, 0, 255], [255, 0, 255], [0, 255, 255], [255, 255, 255],
];
const CUBE = [0, 95, 135, 175, 215, 255] as const;

/** xterm-256 colour index to RGB. */
function xterm(index: number): Rgb {
  if (index < 16) return BASIC[index] ?? [0, 0, 0];
  if (index >= 232) { const grey = 8 + (index - 232) * 10; return [grey, grey, grey]; }
  const cell = index - 16;
  return [CUBE[Math.floor(cell / 36)] ?? 0, CUBE[Math.floor(cell / 6) % 6] ?? 0, CUBE[cell % 6] ?? 0];
}

/** WCAG 2 relative luminance and contrast ratio. */
function luminance([r, g, b]: Rgb): number {
  const channel = (value: number): number => { const c = value / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}
function contrast(a: Rgb, b: Rgb): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (light + 0.05) / (dark + 0.05);
}

const foreground = (sgr: string): Rgb | undefined => { const match = /(?:^|;)38;5;(\d+)/u.exec(sgr); return match ? xterm(Number(match[1])) : undefined; };
const background = (sgr: string): Rgb | undefined => { const match = /(?:^|;)48;5;(\d+)/u.exec(sgr); return match ? xterm(Number(match[1])) : undefined; };

const TEXT_TOKENS = ["accent", "textMuted", "textFaint", "success", "warning", "danger", "info", "code"] as const;
const WHITE: Rgb = [255, 255, 255];
const BLACK: Rgb = [0, 0, 0];
const SOLARIZED_LIGHT: Rgb = [0xfd, 0xf6, 0xe3];
const AA = 4.5;

function worst(palette: Palette, on: Rgb): { token: string; ratio: number } {
  return TEXT_TOKENS.map((token) => ({ token, ratio: contrast(foreground(palette[token]) ?? BLACK, on) })).sort((a, b) => a.ratio - b.ratio)[0] ?? { token: "", ratio: 0 };
}

describe("theme palettes: contrast (WCAG AA, 4.5:1 for text)", () => {
  it("the dark palette's text colours all reach 4.5:1 on black (textFaint was 2.95:1)", () => {
    expect(worst(PALETTE_DARK, BLACK).ratio).toBeGreaterThanOrEqual(AA);
    expect(contrast(xterm(240), BLACK)).toBeLessThan(3);
    expect(PALETTE).toBe(PALETTE_DARK);
  });

  it("the dark palette fails on white, which is why a light palette exists", () => {
    expect(worst(PALETTE_DARK, WHITE).ratio).toBeLessThan(2);
  });

  it("the light palette's text colours all reach 4.5:1 on white and on Solarized light", () => {
    expect(worst(PALETTE_LIGHT, WHITE).ratio).toBeGreaterThanOrEqual(AA);
    expect(worst(PALETTE_LIGHT, SOLARIZED_LIGHT).ratio).toBeGreaterThanOrEqual(AA);
  });

  it("diff rows set their own text colour in every palette, at 7:1 or more on the row background", () => {
    for (const palette of [PALETTE_DARK, PALETTE_LIGHT, PALETTE_HIGH_CONTRAST]) {
      for (const token of ["diffAddBg", "diffDelBg"] as const) {
        const text = foreground(palette[token]);
        const row = background(palette[token]);
        expect(text).toBeDefined();
        expect(row).toBeDefined();
        expect(contrast(text ?? WHITE, row ?? WHITE)).toBeGreaterThanOrEqual(7);
      }
    }
  });

  it("the light palette's diff sign and line number stay readable on the diff row", () => {
    const add = background(PALETTE_LIGHT.diffAddBg) ?? BLACK;
    const del = background(PALETTE_LIGHT.diffDelBg) ?? BLACK;
    expect(contrast(foreground(PALETTE_LIGHT.success) ?? add, add)).toBeGreaterThanOrEqual(AA);
    expect(contrast(foreground(PALETTE_LIGHT.danger) ?? del, del)).toBeGreaterThanOrEqual(AA);
    expect(contrast(foreground(PALETTE_LIGHT.textFaint) ?? add, add)).toBeGreaterThanOrEqual(AA);
    expect(contrast(foreground(PALETTE_LIGHT.textFaint) ?? del, del)).toBeGreaterThanOrEqual(AA);
  });

  it("high contrast never paints text grey or coloured: only bold, underline and the terminal's own colour", () => {
    for (const token of TEXT_TOKENS) expect(PALETTE_HIGH_CONTRAST[token]).toMatch(/^[14]?$/u);
  });
});

describe("theme styles per palette", () => {
  const x = stripTerminal("x");

  it("paints with the chosen palette; dark is the default", () => {
    expect(createTheme({ color: true, ascii: false }).style.accent(x)).toBe("\x1b[38;5;135mx\x1b[39m");
    expect(createTheme({ color: true, ascii: false, palette: "light" }).style.accent(x)).toBe("\x1b[38;5;92mx\x1b[39m");
    expect(createTheme({ color: true, ascii: false, palette: "light" }).style.code(x)).toBe("\x1b[38;5;24mx\x1b[39m");
    const contrastTheme = createTheme({ color: true, ascii: false, palette: "high-contrast" });
    expect(contrastTheme.style.accent(x)).toBe("\x1b[1mx\x1b[22m");
    expect(contrastTheme.style.textMuted(x)).toBe("x");
    expect(contrastTheme.style.code(x)).toBe("\x1b[4mx\x1b[24m");
    expect(createTheme({ color: false, ascii: false, palette: "light" }).style.accent(x)).toBe("x");
  });

  it("a diff row keeps its black text after a nested colour closes", () => {
    const { style } = createTheme({ color: true, ascii: false, palette: "light" });
    const row = style.diffDelBg(joinSafe([style.danger(stripTerminal("-")), stripTerminal(" old")]));
    const open = "\x1b[38;5;16;48;5;224m";
    expect(row).toBe(`${open}\x1b[38;5;124m-\x1b[39m${open} old\x1b[39;49m`);
  });

  it("a wrapped diff row carries its text colour and background onto every row, in every palette", () => {
    for (const palette of ["dark", "light", "high-contrast"] as const) {
      const { style } = createTheme({ color: true, ascii: false, palette });
      const open = `\x1b[${PALETTES[palette].diffDelBg}m`;
      const rows = wrapText(style.diffDelBg(joinSafe([style.danger(stripTerminal("-")), stripTerminal(" uno dos tres cuatro")])), 8);
      expect(rows.length).toBeGreaterThan(1);
      for (const row of rows) expect(row.startsWith(open)).toBe(true);
      // eslint-disable-next-line no-control-regex -- strips our own SGR codes to compare the words
      expect(rows.map((row) => row.replace(/\u001b\[[0-9;]*m/gu, "")).join(" ").replace(/\s+/gu, " ").trim()).toBe("- uno dos tres cuatro");
    }
  });

  it("underlined code in high contrast survives a line break", () => {
    const { style } = createTheme({ color: true, ascii: false, palette: "high-contrast" });
    const rows = wrapText(joinSafe([stripTerminal("run "), style.code(stripTerminal("pnpm install --frozen")), stripTerminal(" now")]), 10);
    expect(rows.length).toBeGreaterThan(1);
    expect(rows.some((row, index) => index > 0 && row.startsWith("\x1b[4m"))).toBe(true);
    // eslint-disable-next-line no-control-regex -- strips our own SGR codes to compare the words
    expect(rows.map((row) => row.replace(/\u001b\[[0-9;]*m/gu, "")).join(" ").replace(/\s+/gu, " ").trim()).toBe("run pnpm install --frozen now");
  });

  it("knows how to close what a palette entry opens", () => {
    expect(sgrClose("38;5;1")).toBe("39");
    expect(sgrClose("48;5;22")).toBe("49");
    expect(sgrClose("38;5;16;48;5;194")).toBe("39;49");
    expect(sgrClose("1")).toBe("22");
    expect(sgrClose("4")).toBe("24");
  });
});

describe("theme choice: FREEVIBE_THEME, the saved setting, COLORFGBG", () => {
  const base = { platform: "darwin" as const, isTTY: true, mode: "rich" as const };

  it("reads the background from COLORFGBG", () => {
    expect(paletteFromColorFgBg("0;15")).toBe("light");
    expect(paletteFromColorFgBg("0;7")).toBe("light");
    expect(paletteFromColorFgBg("15;0")).toBe("dark");
    expect(paletteFromColorFgBg("12;8")).toBe("dark");
    expect(paletteFromColorFgBg("0;default;15")).toBe("light");
    expect(paletteFromColorFgBg("15;default")).toBeUndefined();
    expect(paletteFromColorFgBg("")).toBeUndefined();
    expect(paletteFromColorFgBg(undefined)).toBeUndefined();
  });

  it("auto picks light only when the terminal reports a light background; otherwise dark", () => {
    expect(themeOptions({ ...base, env: {} }).palette).toBe("dark");
    expect(themeOptions({ ...base, env: { COLORFGBG: "0;15" } }).palette).toBe("light");
    expect(themeOptions({ ...base, env: { COLORFGBG: "15;0" } }).palette).toBe("dark");
    expect(themeOptions({ ...base, env: { COLORFGBG: "0;15" }, saved: "auto" }).palette).toBe("light");
  });

  it("the saved theme wins over COLORFGBG, and FREEVIBE_THEME wins over the saved theme", () => {
    expect(themeOptions({ ...base, env: { COLORFGBG: "15;0" }, saved: "light" }).palette).toBe("light");
    expect(themeOptions({ ...base, env: { FREEVIBE_THEME: "high-contrast" }, saved: "light" }).palette).toBe("high-contrast");
    expect(themeOptions({ ...base, env: { FREEVIBE_THEME: " Light " } }).palette).toBe("light");
    expect(themeOptions({ ...base, env: { FREEVIBE_THEME: "banana" }, saved: "light" }).palette).toBe("light");
    expect(resolvePalette({ FREEVIBE_THEME: "dark", COLORFGBG: "0;15" })).toBe("dark");
    expect(themeChoice({ FREEVIBE_THEME: "none" }, "light")).toBe("none");
  });

  it("the none theme turns colour off, even under FORCE_COLOR", () => {
    expect(themeOptions({ ...base, env: {}, saved: "none" }).color).toBe(false);
    expect(themeOptions({ ...base, env: { FREEVIBE_THEME: "none", FORCE_COLOR: "1" } }).color).toBe(false);
    expect(themeOptions({ ...base, env: {}, saved: "light" }).color).toBe(true);
  });

  it("hands the saved theme to code that only sees an environment", () => {
    expect(withSavedTheme({ TERM: "xterm" }, undefined)).toEqual({ TERM: "xterm" });
    expect(withSavedTheme({ TERM: "xterm" }, "light")).toEqual({ TERM: "xterm", FREEVIBE_THEME: "light" });
    expect(withSavedTheme({ FREEVIBE_THEME: "dark" }, "light")).toEqual({ FREEVIBE_THEME: "dark" });
    expect(withSavedTheme({ FREEVIBE_THEME: "banana" }, "light")).toEqual({ FREEVIBE_THEME: "light" });
  });

  it("accepts only the known theme names", () => {
    expect(["auto", "dark", "light", "high-contrast", "none"].every(isThemeChoice)).toBe(true);
    expect(isThemeChoice("solarized")).toBe(false);
    expect(isThemeChoice(undefined)).toBe(false);
  });
});

describe("reduced motion", () => {
  const base = { platform: "darwin" as const, isTTY: true };

  it("FREEVIBE_REDUCED_MOTION=1 and line mode still the spinner to one frame", () => {
    expect(themeOptions({ ...base, mode: "rich", env: {} }).reducedMotion).toBe(false);
    expect(themeOptions({ ...base, mode: "rich", env: { FREEVIBE_REDUCED_MOTION: "1" } }).reducedMotion).toBe(true);
    expect(themeOptions({ ...base, mode: "line", env: {} }).reducedMotion).toBe(true);
    expect(createTheme({ color: true, ascii: false }).spinner).toHaveLength(10);
    expect(createTheme({ color: true, ascii: false, reducedMotion: true }).spinner).toEqual(["●"]);
    expect(createTheme({ color: true, ascii: true, reducedMotion: true }).spinner).toEqual(["*"]);
  });
});
