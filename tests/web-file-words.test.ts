/**
 * The composer's `@` words (P02): when the caret sits in an `@` word the page asks the server for files;
 * a pick replaces the word and leaves the caret after a space; the chips are the `@` files in the text,
 * quoted names included, in order and without repeats.
 */
import { describe, expect, it } from "vitest";
import { atWordBefore, fileChips, pickFile, removeChip } from "../web/project/file-words.js";

describe("@ words", () => {
  it("sees an @ word only at the caret, after a space or at the start", () => {
    expect(atWordBefore("mira @no", 8)).toBe(true);
    expect(atWordBefore("@", 1)).toBe(true);
    expect(atWordBefore("mira @no y", 10)).toBe(false);
    expect(atWordBefore("correo@dominio", 14)).toBe(false);
    expect(atWordBefore("mira", 4)).toBe(false);
  });

  it("replaces the word with the pick and a space, caret after it", () => {
    expect(pickFile("mira @no", { from: 5, to: 8 }, "@notas.md")).toEqual({ text: "mira @notas.md ", caret: 15 });
    expect(pickFile("@do y más", { from: 0, to: 3 }, "@docs/")).toEqual({ text: "@docs/ y más", caret: 6 });
  });

  it("lists the chips of the text and removes one", () => {
    expect(fileChips('lee @notas.md y @"con espacio.txt", luego @notas.md')).toEqual(["notas.md", "con espacio.txt"]);
    expect(fileChips("correo@dominio.es @")).toEqual([]);
    expect(removeChip('lee @notas.md y @"con espacio.txt"', "con espacio.txt")).toBe("lee @notas.md y");
    expect(removeChip("lee @notas.md y", "notas.md")).toBe("lee y");
  });
});
