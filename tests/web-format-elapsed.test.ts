/**
 * S6-R2-05: seconds on the page follow the language like the terminal's elapsed() (src/app/views/format.ts):
 * «0,4 s» in Spanish, «0.4 s» in English, one decimal under a minute, then «2 min 5 s», «3 min»,
 * «2 h 59 min», «2 d 4 h». A no-break space keeps each number with its unit.
 */
import { describe, expect, it } from "vitest";
import { formatElapsed } from "../web/format.js";

const NBSP = " ";
/** A no-break space after each number, a plain one between the groups ("2 min 5 s"). */
const sp = (text: string): string => text.replace(/(\d) /gu, `$1${NBSP}`);

describe("formatElapsed (S6-R2-05)", () => {
  it("uses the language's decimal separator under a minute, with one decimal", () => {
    expect(formatElapsed(400, "es")).toBe(sp("0,4 s"));
    expect(formatElapsed(400, "en")).toBe(sp("0.4 s"));
    expect(formatElapsed(2_000, "es")).toBe(sp("2,0 s"));
    expect(formatElapsed(59_940, "es")).toBe(sp("59,9 s"));
    expect(formatElapsed(-5, "es")).toBe(sp("0,0 s"));
  });

  it("switches to the terminal's span past a minute", () => {
    expect(formatElapsed(60_000, "es")).toBe(sp("1 min"));
    expect(formatElapsed(125_000, "es")).toBe(sp("2 min 5 s"));
    expect(formatElapsed(10 * 60_000 + 5_000, "en")).toBe(sp("10 min"));
    expect(formatElapsed(2 * 3_600_000 + 59 * 60_000, "es")).toBe(sp("2 h 59 min"));
    expect(formatElapsed(3 * 3_600_000, "en")).toBe(sp("3 h"));
    expect(formatElapsed(2 * 86_400_000 + 4 * 3_600_000, "es")).toBe(sp("2 d 4 h"));
  });
});
