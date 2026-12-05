import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const HELPERS_DIR = join(import.meta.dirname, "helpers");

/** Format, surrogate, line/paragraph separator and combining-mark code points: invisible or easy to lose in source. */
const RAW_HIDDEN = /[\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Mn}\p{Me}]/u;

function hiddenCodePoints(source: string): string[] {
  return source.split("\n").flatMap((line, index) =>
    [...line]
      .filter((char) => RAW_HIDDEN.test(char))
      .map((char) => `line ${index + 1}: U+${(char.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}`),
  );
}

describe("shared test helpers source", () => {
  it("detects a raw hidden code point (positive control)", () => {
    expect(hiddenCodePoints('"ok",\n"‮",\n"é"')).toEqual(["line 2: U+202E", "line 3: U+0301"]);
  });

  it("writes every invisible or combining code point as an escape, never raw (Trojan Source)", () => {
    const files = readdirSync(HELPERS_DIR).filter((name) => name.endsWith(".ts"));
    expect(files).toContain("terminal-fuzz.ts");
    const found = files.flatMap((name) =>
      hiddenCodePoints(readFileSync(join(HELPERS_DIR, name), "utf8")).map((hit) => `${name} ${hit}`),
    );
    expect(found).toEqual([]);
  });
});
