import { describe, expect, it } from "vitest";
import { stripTerminal } from "../src/lib/sanitize.js";
import { createTheme } from "../src/tui/theme.js";
import { textWidth } from "../src/tui/width.js";
import { padCells, truncateCells, wrapExact, wrapText } from "../src/tui/wrap.js";
import { joinSafe } from "../src/lib/safe-text.js";
import { stripSgr } from "./helpers/fake-tty.js";
import { growthRatio, HEAVY_TEST_TIMEOUT_MS } from "./helpers/timing.js";

const safe = (text: string) => stripTerminal(text);
const color = createTheme({ color: true, ascii: false });
const plain = createTheme({ color: false, ascii: false });

describe("wrapText", () => {
  it("keeps short lines and splits on newlines", () => {
    expect(wrapText(safe("hola"), 10)).toEqual(["hola"]);
    expect(wrapText(safe("uno\ndos"), 10)).toEqual(["uno", "dos"]);
    expect(wrapText(safe(""), 10)).toEqual([""]);
  });

  it("wraps at word boundaries and hard-breaks long words", () => {
    expect(wrapText(safe("añade tests para slugify"), 10)).toEqual(["añade", "tests para", "slugify"]);
    expect(wrapText(safe("abcdefghijkl"), 5)).toEqual(["abcde", "fghij", "kl"]);
  });

  it("expands tabs to two spaces (§7.5)", () => {
    expect(wrapText(safe("\tx"), 10)).toEqual(["  x"]);
  });

  it("never splits a grapheme or a wide character", () => {
    const rows = wrapText(safe("abcd日日日"), 5);
    expect(rows).toEqual(["abcd", "日日", "日"]);
    expect(wrapText(safe("e\u0301e\u0301e\u0301"), 2)).toEqual(["e\u0301e\u0301", "e\u0301"]);
    for (const row of wrapText(safe("😀😀😀 👨\u200d👩\u200d👧 🇪🇸🇪🇸"), 5)) expect(textWidth(row)).toBeLessThanOrEqual(5);
  });

  it("closes styles at a break and reopens them on the next row", () => {
    const rows = wrapText(color.style.bold(safe("uno dos tres")), 7);
    expect(rows.map(stripSgr)).toEqual(["uno dos", "tres"]);
    expect(rows[0]?.startsWith("\x1b[1m")).toBe(true);
    expect(rows[0]?.endsWith("\x1b[0m")).toBe(true);
    expect(rows[1]?.startsWith("\x1b[1m")).toBe(true);
  });

  it("gives a character wider than the row a row of its own, with no empty row first", () => {
    expect(wrapText(safe("日a"), 1)).toEqual(["日", "a"]);
    expect(wrapText(safe("a日b"), 1)).toEqual(["a", "日", "b"]);
  });

  it("replays only the styles still open at a break (a closed span is not replayed)", () => {
    const line = joinSafe([color.style.bold(safe("uno")), safe(" dos tres cuatro")]);
    const rows = wrapText(line, 8);
    expect(rows.map(stripSgr)).toEqual(["uno dos", "tres", "cuatro"]);
    expect(rows[1]).toBe("tres");
    const spans = joinSafe(Array.from({ length: 500 }, () => joinSafe([color.style.bold(safe("ab")), safe(" ")])));
    for (const row of wrapText(joinSafe([spans, color.style.cyan(safe("fin del texto"))]), 9).slice(1)) {
      expect(row.startsWith("\x1b[1m\x1b[22m")).toBe(false);
      expect(row.split("\x1b[").length - 1).toBeLessThanOrEqual(12);
    }
  });

  it("wraps long lines in linear time (200 KB plain, 185 KB in 5,000 styled spans)", async () => {
    const plainLine = (words: number) => safe("palabra ".repeat(words));
    const styledLine = (spans: number) => joinSafe(Array.from({ length: spans }, () => color.style.bold(safe("palabra uno dos tres cuatro "))));
    for (const [small, large] of [[plainLine(6_250), plainLine(25_000)], [styledLine(1_250), styledLine(5_000)]] as const) {
      // Linear time is a growth property: 4x the text takes about 4x the CPU time, quadratic about 16x. A ratio
      // holds on a slow CI runner where a fixed 250 ms bound did not (Node 22 runners, helpers/timing.ts growthRatio).
      expect(growthRatio(small, large, (line) => wrapText(line, 79), 9)).toBeLessThan(9);
      expect(wrapText(large, 79).length).toBeGreaterThan(1_500);
    }
  });

  it("returns rows whose width never exceeds the limit", () => {
    const sample = safe("Lorem ipsum dolor sit amet, 日本語のテキスト consectetur adipiscing elit 😀 x");
    for (const width of [2, 3, 7, 13, 40]) {
      for (const row of wrapText(sample, width)) expect(textWidth(row), `width ${width}`).toBeLessThanOrEqual(width);
    }
  });
});

describe("wrapExact (box bodies: a command must read back exactly, §7.4)", () => {
  const gap = safe("·");

  it("hard-breaks by cells and keeps every space, so rows concatenate back to the line", () => {
    expect(wrapExact(safe("ab cd ef"), 3, gap)).toEqual(["ab ", "cd ", "ef"]);
    expect(wrapExact(safe("abc def"), 3, gap)).toEqual(["abc", " de", "f"]);
    expect(wrapExact(safe("uno\ndos"), 10, gap)).toEqual(["uno", "dos"]);
    expect(wrapExact(safe(""), 10, gap)).toEqual([""]);
    const line = "rm -rf ./a b  c   d ~ && echo 'x  y'";
    for (const width of [1, 2, 5, 7, 11]) expect(wrapExact(safe(line), width, gap).join(""), `width ${width}`).toBe(line);
  });

  it("tells `X Y` from `XY` when the space falls at a break", () => {
    const path = `./src/${"x".repeat(9)}`;
    expect(wrapExact(safe(`${path} ~`), path.length, gap)).not.toEqual(wrapExact(safe(`${path}~`), path.length, gap));
  });

  it("fills the cell a wide character leaves at a row's end with the gap mark, never a space", () => {
    expect(wrapExact(safe("abcd 日"), 5, gap)).toEqual(["abcd ", "日"]);
    expect(wrapExact(safe("abc日"), 4, gap)).toEqual(["abc·", "日"]);
    expect(wrapExact(safe("abc 日"), 4, gap)).not.toEqual(wrapExact(safe("abc日"), 4, gap));
    expect(wrapExact(safe("日a"), 1, gap)).toEqual(["日", "a"]);
  });

  it("closes styles at a break and reopens them on the next row; the gap mark goes after the reset", () => {
    const rows = wrapExact(color.style.bold(safe("uno dos tres")), 5, gap);
    expect(rows.map(stripSgr)).toEqual(["uno d", "os tr", "es"]);
    expect(rows[0]?.endsWith("\x1b[0m")).toBe(true);
    expect(rows[1]?.startsWith("\x1b[1m")).toBe(true);
    const gapped = wrapExact(color.style.bold(safe("abc日")), 4, color.style.textFaint(gap));
    expect(gapped[0]).toBe("\x1b[1mabc\x1b[0m\x1b[38;5;244m·\x1b[39m");
  }, HEAVY_TEST_TIMEOUT_MS);

  it("tracks background colours too: a diff background is closed at a break and reopened", () => {
    const rows = wrapExact(color.style.diffAddBg(safe("uno dos tres")), 5, gap);
    expect(rows[0]?.endsWith("\x1b[0m")).toBe(true);
    expect(rows[1]?.startsWith("\x1b[38;5;231;48;5;22m")).toBe(true);
    expect(wrapText(color.style.diffAddBg(safe("ab")), 5)).toEqual(["\x1b[38;5;231;48;5;22mab\x1b[39;49m"]);
  });

  it("wraps a 200 KB line in linear time and never exceeds the width", async () => {
    // Linear time as a growth ratio, not a fixed bound (see the wrapText test above).
    const line = (words: number) => safe("palabra ".repeat(words));
    expect(growthRatio(line(6_250), line(25_000), (text) => wrapExact(text, 79, gap), 9)).toBeLessThan(9);
    const rows = wrapExact(line(25_000), 79, gap);
    expect(rows.join("")).toBe("palabra ".repeat(25_000));
    for (const width of [2, 3, 7, 13]) {
      for (const row of wrapExact(safe("Lorem 日本語のテキスト 😀 x e\u0301"), width, gap)) expect(textWidth(row)).toBeLessThanOrEqual(width);
    }
  }, HEAVY_TEST_TIMEOUT_MS);
});

describe("truncateCells and padCells", () => {
  it("cuts from the right with an ellipsis, by cells", () => {
    expect(truncateCells(safe("kilo › reflection/beam-contributor"), 12, plain)).toBe("kilo › refl…");
    expect(textWidth(truncateCells(safe("日本語のテキスト"), 7, plain))).toBeLessThanOrEqual(7);
    expect(truncateCells(safe("corto"), 12, plain)).toBe("corto");
    expect(truncateCells(safe("abc"), 0, plain)).toBe("");
  });

  it("keeps styles balanced when it cuts", () => {
    const cut = truncateCells(color.style.cyan(safe("abcdefghij")), 5, color);
    expect(stripSgr(cut)).toBe("abcd…");
    expect(cut.endsWith("\x1b[0m")).toBe(true);
  });

  it("pads to an exact cell width", () => {
    expect(padCells(safe("日"), 4)).toBe("日  ");
    expect(padCells(safe("abcdef"), 4)).toBe("abcdef");
  });
});
