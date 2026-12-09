/**
 * S4-R1-09: the inline Markdown pass runs on every streamed delta of a reply, so it must stay linear on
 * model text. The old lazy alternation went quadratic on unclosed `**` and `[` (32 000 characters of
 * "**a " took about 260 ms, of "[" about 140 ms at 8 000). The scanner must find exactly what that
 * pattern found, so the pattern stays here as the oracle for a seeded differential test.
 */
import { describe, expect, it } from "vitest";
import { inlineTokens, safeHref, type InlineToken } from "../web/md-parse.js";
import { pick, randomInt, seededRandom } from "./helpers/seeded-random.js";
import { growthRatio, HEAVY_TEST_TIMEOUT_MS } from "./helpers/timing.js";

const ORACLE = /`([^`\n]+)`|\*\*(?=\S)([^\n]*?\S)\*\*|(?<![\w*])\*(?=[^\s*])([^*\n]*?[^\s*])\*(?![\w*])|(?<![\w_])_(?=[^\s_])([^_\n]*?[^\s_])_(?![\w_])|\[([^\]\n]+)\]\(([^()\s]+)\)/g;

/** The S4 inline parser as it was, on the old pattern. */
function oracleTokens(text: string, appPort = ""): InlineToken[] {
  const tokens: InlineToken[] = [];
  const pattern = new RegExp(ORACLE.source, "g");
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    const [whole, code, strong, starEm, lineEm, label, href] = match;
    const link = label !== undefined ? safeHref(href ?? "", appPort) : "";
    if (label !== undefined && !link) continue;
    if (match.index > last) tokens.push({ type: "text", text: text.slice(last, match.index) });
    if (code !== undefined) tokens.push({ type: "code", text: code });
    else if (strong !== undefined) tokens.push({ type: "strong", children: oracleTokens(strong, appPort) });
    else if (starEm !== undefined || lineEm !== undefined) tokens.push({ type: "em", children: oracleTokens(starEm ?? lineEm ?? "", appPort) });
    else tokens.push({ type: "link", href: link, children: oracleTokens(label ?? "", appPort) });
    last = match.index + whole.length;
  }
  if (last < text.length) tokens.push({ type: "text", text: text.slice(last) });
  return tokens;
}

/** Pieces that hit every branch and edge of the pattern: delimiters, words, spaces, newlines, URLs. */
const PIECES = [
  "*", "**", "***", "_", "__", "`", "``", "[", "]", "(", ")", "](", " ", "  ", "\n", "\t", " ", "a", "b", "x_y", "1", "é", "-",
  "https://e.co/x", "http://127.0.0.1:4141/#k", "javascript:x", "](https://e.co/a)", "[t](https://e.co/b)", "**c**", "*d*", "_e_", "`f`",
] as const;

function randomText(random: () => number): string {
  const length = randomInt(random, 0, 24);
  return Array.from({ length }, () => pick(random, PIECES)).join("");
}

describe("inline Markdown scanner (S4-R1-09)", () => {
  it("finds exactly what the old pattern found, on a seeded corpus", () => {
    const random = seededRandom(0x5409);
    const seen = new Set<string>();
    for (let index = 0; index < 20_000; index += 1) {
      const text = randomText(random);
      const port = index % 2 === 0 ? "4141" : "";
      const tokens = inlineTokens(text, port);
      expect(tokens, JSON.stringify(text)).toEqual(oracleTokens(text, port));
      for (const token of tokens) seen.add(token.type);
    }
    expect([...seen].sort()).toEqual(["code", "em", "link", "strong", "text"]);
  }, HEAVY_TEST_TIMEOUT_MS);

  it("keeps the documented cases", () => {
    const cases = ["**a** **b", "a **b ** c**", "***x***", "*a*b *c* d*", "_a_b _c_", "x*y* *z*", "`a\nb` `c`", "[a\nb](https://e.co) [c](https://e.co)", "[a](https://e.co x) [b](https://e.co)", "**[a](https://e.co)** *[b](http://h.io)*"];
    for (const text of cases) expect(inlineTokens(text), text).toEqual(oracleTokens(text));
  });

  const ADVERSARIAL: Record<string, (size: number) => string> = {
    "unclosed bold": (size) => "**a ".repeat(size / 4),
    "unclosed brackets": (size) => "[".repeat(size),
    "labels with no link": (size) => "[a]".repeat(size / 3),
    "unclosed code": (size) => "`a".repeat(size / 2),
    "unclosed italics": (size) => "*a _b ".repeat(size / 6),
    "bold with a newline before every closer": (size) => "**a\nb** ".repeat(size / 8),
    "hrefs that never close": (size) => "[a](https://e.co/".repeat(size / 17),
  };

  for (const [name, build] of Object.entries(ADVERSARIAL)) {
    it(`stays linear on ${name}`, () => {
      expect(growthRatio(build(8_000), build(32_000), (text) => inlineTokens(text), 9)).toBeLessThan(9);
    }, HEAVY_TEST_TIMEOUT_MS);
  }
});
