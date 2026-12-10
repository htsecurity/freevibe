import { describe, expect, it } from "vitest";
import { createTerminalStripper, stripTerminal } from "../src/lib/sanitize.js";
import { createMarkdownStream, renderMarkdown, renderMarkdownLine } from "../src/tui/markdown.js";
import { createTheme } from "../src/tui/theme.js";
import { stripSgr } from "./helpers/fake-tty.js";
import { FUZZ_SEED, MULTI_LINE, forbidden, hostileString, prng } from "./helpers/terminal-fuzz.js";

const theme = createTheme({ color: true, ascii: false });
const s = (text: string) => stripTerminal(text);

describe("markdown-lite (§7.5)", () => {
  it("renders headings bold, inline code in the code colour and **bold**", () => {
    expect(renderMarkdownLine(s("## Resumen"), theme)).toBe("\x1b[1mResumen\x1b[22m");
    expect(renderMarkdownLine(s("usa `node --test` ya"), theme)).toBe("usa \x1b[38;5;152mnode --test\x1b[39m ya");
    expect(renderMarkdownLine(s("es **muy** fácil"), theme)).toBe("es \x1b[1mmuy\x1b[22m fácil");
  });

  it("leaves markup inside inline code alone", () => {
    expect(stripSgr(renderMarkdownLine(s("`a **b** c`"), theme))).toBe("a **b** c");
  });

  it("shows links as `text (url)` and never as OSC 8", () => {
    const line = renderMarkdownLine(s("mira [la guía](https://example.com/g) ahora"), theme);
    expect(line).toBe("mira la guía (https://example.com/g) ahora");
    expect(line).not.toContain("\x1b]");
  });

  it("keeps bullets and indentation", () => {
    expect(stripSgr(renderMarkdownLine(s("- uno"), theme))).toBe("- uno");
    expect(stripSgr(renderMarkdownLine(s("  * dos **x**"), theme))).toBe("  - dos x");
  });

  it("puts fenced code behind a faint gutter, with no inline styling", () => {
    const lines = renderMarkdown(s("antes\n```js\nconst a = `**x**`;\n```\ndespués"), theme);
    expect(lines.map(stripSgr)).toEqual(["antes", "│ const a = `**x**`;", "después"]);
    expect(lines[1]).toContain("\x1b[38;5;244m│\x1b[39m");
  });

  it("commits a fence only when it closes, and flushes an unclosed one at the end", () => {
    const stream = createMarkdownStream(theme);
    expect(stream.push(s("```"))).toEqual([]);
    expect(stream.push(s("línea 1"))).toEqual([]);
    expect(stream.pending().map(stripSgr)).toEqual(["│ línea 1"]);
    expect(stream.push(s("```")).map(stripSgr)).toEqual(["│ línea 1"]);
    expect(stream.push(s("texto")).map(stripSgr)).toEqual(["texto"]);
    expect(stream.push(s("```"))).toEqual([]);
    expect(stream.push(s("sin cerrar"))).toEqual([]);
    expect(stream.end().map(stripSgr)).toEqual(["│ sin cerrar"]);
  });

  it("never lets model markup produce a control character (S1 fuzz corpus)", () => {
    const random = prng(FUZZ_SEED);
    for (let round = 0; round < 300; round += 1) {
      const stripper = createTerminalStripper();
      const text = stripper.push(`**${hostileString(random)}** \`${hostileString(random)}\` [a](${hostileString(random)})`);
      for (const line of renderMarkdown(text, theme)) expect(forbidden(stripSgr(line), MULTI_LINE)).toEqual([]);
    }
  });
});

/** The inline grammar as it was written with a regex: the oracle for the linear scanner. */
const INLINE_ORACLE = /`([^`]+)`|\*\*([^*]+)\*\*|\[([^\]\n]+)\]\(([^)\s]+)\)/g;

function oracleInline(line: string): string {
  let out = "";
  let last = 0;
  for (const match of line.matchAll(INLINE_ORACLE)) {
    const [whole, code, bold, linkText, url] = match;
    out += line.slice(last, match.index);
    if (code !== undefined) out += theme.style.code(s(code));
    else if (bold !== undefined) out += theme.style.bold(s(bold));
    else out += `${linkText ?? ""} (${url ?? ""})`;
    last = match.index + whole.length;
  }
  return out + line.slice(last);
}

describe("inline markup scanner", () => {
  it("matches the regex grammar on random markup (seeded)", () => {
    const random = prng(FUZZ_SEED);
    const alphabet = ["`", "*", "**", "[", "]", "(", ")", " ", "a", "b", "\t", "ñ", "日"];
    for (let round = 0; round < 3_000; round += 1) {
      const length = Math.floor(random() * 24);
      const line = Array.from({ length }, () => alphabet[Math.floor(random() * alphabet.length)] ?? "a").join("");
      // A leading heading or bullet marker is outside the inline grammar.
      const plain = `x${line}`;
      expect(renderMarkdownLine(s(plain), theme), JSON.stringify(plain)).toBe(oracleInline(plain));
    }
  });

  it.each([
    ["100,000 `[`", "[".repeat(100_000)],
    ["`[a](` repeated", "[a](".repeat(25_000)],
    ["backtick openers", "`a".repeat(50_000)],
    ["bold openers", "**a".repeat(35_000)],
    ["`[a]` repeated", "[a]".repeat(35_000)],
  ])("renders a hostile 100 KB line in linear time (%s)", (_name, line) => {
    const started = performance.now();
    const out = renderMarkdownLine(s(line), theme);
    expect(performance.now() - started).toBeLessThan(250);
    expect(stripSgr(out).length).toBeGreaterThan(0);
  });

  it("returns a line that already holds an escape sequence unchanged", () => {
    const styled = theme.style.bold(s("**no** `toca` [x](y)"));
    expect(renderMarkdownLine(styled, theme)).toBe(styled);
  });
});
