import { describe, expect, it } from "vitest";
import { codePointWidth, graphemeWidth, rowsAt, segment, textWidth } from "../src/tui/width.js";

describe("character width (§7.1 width.ts)", () => {
  it.each([
    ["a", 1],
    ["ñ", 1],
    ["日", 2],
    ["한", 2],
    ["１", 2],
    ["\u3000", 2],
    ["✓", 1],
    ["›", 1],
    ["╭", 1],
    ["⠼", 1],
    ["\u00ad", 1],
    ["\u0600", 0],
    ["\u200b", 0],
  ])("code point %s is %i cells", (char, width) => {
    expect(codePointWidth(char.codePointAt(0) ?? 0)).toBe(width);
  });

  it.each([
    ["combining acute", "e\u0301", 1],
    ["two combining marks", "a\u0308\u0323", 1],
    ["emoji", "😀", 2],
    ["ZWJ family", "👨\u200d👩\u200d👧\u200d👦", 2],
    ["flag", "🇪🇸", 2],
    ["heart with VS16", "❤\ufe0f", 2],
    ["heart text style", "❤", 1],
    ["keycap", "1\ufe0f\u20e3", 2],
    ["zero-width space", "\u200b", 0],
    ["Devanagari conjunct (summed per code point, as wcwidth terminals do)", "क\u094d\u200dष", 2],
  ])("grapheme %s is %i cells", (_name, grapheme, width) => {
    expect(graphemeWidth(grapheme)).toBe(width);
  });

  it("measures text, skipping SGR sequences", () => {
    expect(textWidth("hola")).toBe(4);
    expect(textWidth("\x1b[1mhola\x1b[22m")).toBe(4);
    expect(textWidth("日本語 ok")).toBe(9);
    expect(textWidth("cafe\u0301")).toBe(4);
    expect(textWidth("")).toBe(0);
  });

  it("segments into escapes and graphemes", () => {
    expect(segment("\x1b[36ma\x1b[39m日e\u0301")).toEqual([
      { kind: "escape", text: "\x1b[36m", start: 0 },
      { kind: "char", text: "a", width: 1, start: 5 },
      { kind: "escape", text: "\x1b[39m", start: 6 },
      { kind: "char", text: "日", width: 2, start: 11 },
      { kind: "char", text: "e\u0301", width: 1, start: 12 },
    ]);
  });

  it("counts terminal rows with autowrap, wide characters moving whole to the next row", () => {
    expect(rowsAt("", 10)).toBe(1);
    expect(rowsAt("0123456789", 10)).toBe(1);
    expect(rowsAt("01234567890", 10)).toBe(2);
    // "abcd" + "日日" + "日": a wide character never splits across rows.
    expect(rowsAt("abcd日日日", 5)).toBe(3);
    expect(rowsAt("\x1b[1mabc\x1b[22m", 2)).toBe(2);
  });
});
