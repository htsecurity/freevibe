/**
 * S4-R2-01, S4-R2-03: the block pass runs on every streamed frame of a reply and again when a saved chat is
 * opened, so model text must not be able to make it (or the DOM built from it) unbounded.
 *
 * - Nested `>` quotes recursed once per level with no cap: 16 000 characters threw RangeError in Node, and
 *   the nested blockquotes hung WebKit's layout (exponential in depth) and crashed Chromium.
 * - The heading pattern's lazy body with an optional `\s+#+` tail went quadratic on a long heading line
 *   (32 000 characters took about 670 ms). The old pattern stays here as the oracle for a seeded
 *   differential test, so the linear version finds exactly what it found.
 */
import { describe, expect, it } from "vitest";
import { isTableSeparator, MAX_LIST_DEPTH, MAX_QUOTE_DEPTH, parseBlocks, type Block } from "../web/md-parse.js";
import { pick, randomInt, seededRandom } from "./helpers/seeded-random.js";
import { fastestRun, growthRatio, HEAVY_TEST_TIMEOUT_MS } from "./helpers/timing.js";

/** How many blockquotes are nested at the deepest point. */
function quoteDepth(blocks: readonly Block[]): number {
  return Math.max(0, ...blocks.map((block) => (block.type === "quote" ? 1 + quoteDepth(block.blocks) : 0)));
}

/** The innermost blocks of a chain of single quotes. */
function innermost(blocks: readonly Block[]): readonly Block[] {
  const only = blocks[0];
  return blocks.length === 1 && only?.type === "quote" ? innermost(only.blocks) : blocks;
}

describe("parseBlocks: nested quotes (S4-R2-01)", () => {
  it("nests at most MAX_QUOTE_DEPTH blockquotes and keeps deeper text as a plain paragraph", () => {
    expect(MAX_QUOTE_DEPTH).toBe(8);
    const blocks = parseBlocks(`${">".repeat(10)}x`);
    expect(quoteDepth(blocks)).toBe(MAX_QUOTE_DEPTH);
    expect(innermost(blocks)).toEqual([{ type: "p", text: ">>x" }]);
  });

  it("keeps quotes up to the cap as they were", () => {
    const blocks = parseBlocks(`${"> ".repeat(MAX_QUOTE_DEPTH)}fondo\n${"> ".repeat(MAX_QUOTE_DEPTH)}**dos**`);
    expect(quoteDepth(blocks)).toBe(MAX_QUOTE_DEPTH);
    expect(innermost(blocks)).toEqual([{ type: "p", text: "fondo\n**dos**" }]);
  });

  it("a run of quote lines past the cap stays one paragraph, and what follows it still parses", () => {
    const deep = `${">".repeat(MAX_QUOTE_DEPTH)}`;
    const blocks = parseBlocks(`${deep}> a\n${deep}>> b\n${deep}c\n\nfuera`);
    expect(quoteDepth(blocks)).toBe(MAX_QUOTE_DEPTH);
    expect(innermost([blocks[0] as Block])).toEqual([{ type: "p", text: "> a\n>> b" }, { type: "p", text: "c" }]);
    expect(blocks[1]).toEqual({ type: "p", text: "fuera" });
  });

  it.each([
    ["quoteNest", (n: number): string => `${">".repeat(n)}x`],
    ["quoteNestSp", (n: number): string => `${"> ".repeat(n / 2)}x`],
    ["many lines", (n: number): string => Array.from({ length: n / 100 }, () => `${">".repeat(100)}x`).join("\n")],
  ])("%s: 16 000 characters parse without throwing, in bounded time", async (_name, build) => {
    const text = build(16_000);
    const timed = await fastestRun(() => parseBlocks(text), 50);
    expect(quoteDepth(timed.result)).toBe(MAX_QUOTE_DEPTH);
    expect(timed.ms).toBeLessThan(50);
  }, HEAVY_TEST_TIMEOUT_MS);
});

/** The S4 heading pattern, as it was. */
const ORACLE = /^\s{0,3}(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/;

function oracleHeading(line: string): { readonly level: number; readonly text: string } | undefined {
  const match = ORACLE.exec(line);
  return match ? { level: (match[1] ?? "#").length, text: match[2] ?? "" } : undefined;
}

function parsedHeading(line: string): { readonly level: number; readonly text: string } | undefined {
  const [block] = parseBlocks(line);
  return block?.type === "heading" ? { level: block.level, text: block.text } : undefined;
}

const PIECES = ["#", "##", "###", "#######", " ", "  ", "\t", "\r", " ", "　", "a", "b", "é", "x#", "#x", " #", "# ", "-", "*", "`", ">"] as const;

describe("parseBlocks: headings (S4-R2-03)", () => {
  it.each([
    ["# Título", { level: 1, text: "Título" }],
    ["### a ###", { level: 3, text: "a" }],
    ["## a #b", { level: 2, text: "a #b" }],
    ["# #", { level: 1, text: "#" }],
    ["#  ##", { level: 1, text: "##" }],
    ["# foo # #", { level: 1, text: "foo #" }],
    ["#", undefined],
    ["####### siete", undefined],
    ["    # indented code", undefined],
  ])("%j reads as the old pattern read it", (line, expected) => {
    expect(oracleHeading(line)).toEqual(expected);
    expect(parsedHeading(line)).toEqual(expected);
  });

  it("matches the old pattern on 20 000 seeded random lines", () => {
    const random = seededRandom(0x5eed_4203);
    for (let index = 0; index < 20_000; index += 1) {
      const line = Array.from({ length: randomInt(random, 0, 12) }, () => pick(random, PIECES)).join("");
      const expected = oracleHeading(line);
      // A line the old pattern did not read as a heading may still be another block; only headings are compared.
      if (expected === undefined) expect(parsedHeading(line), JSON.stringify(line)).toBeUndefined();
      else expect(parsedHeading(line), JSON.stringify(line)).toEqual(expected);
    }
  });

  it.each([
    ["headHash", (n: number): string => `###### a${" #".repeat(n / 2)}x`],
    ["heading", (n: number): string => `# a${" ".repeat(n)}b`],
    ["headingTabs", (n: number): string => `# a${"\t".repeat(n)}b`],
  ])("%s: 64 000 characters parse in under 50 ms and grow linearly", async (_name, build) => {
    const timed = await fastestRun(() => parseBlocks(build(64_000)), 50);
    expect(timed.ms).toBeLessThan(50);
    expect(growthRatio(build(64_000), build(256_000), (text) => parseBlocks(text), 9)).toBeLessThan(9);
  }, HEAVY_TEST_TIMEOUT_MS);
});

/** How deep listNode (web/md.ts) nests `items`: an item belongs to the nearest item above it with a smaller indent. */
function listDepth(items: readonly { readonly indent: number }[]): number {
  let chain: number[] = [];
  let deepest = 0;
  for (const item of items) {
    while (chain.length > 0 && (chain[chain.length - 1] ?? 0) >= item.indent) chain = chain.slice(0, -1);
    chain = [...chain, item.indent];
    deepest = Math.max(deepest, chain.length);
  }
  return deepest;
}

describe("parseBlocks: nested lists (S4-R3-02)", () => {
  const staircase = (levels: number): string => Array.from({ length: levels }, (_, level) => `${" ".repeat(level)}- nivel ${level}`).join("\n");

  it("nests at most MAX_LIST_DEPTH lists and keeps every item, in order", () => {
    expect(MAX_LIST_DEPTH).toBe(8);
    const [block] = parseBlocks(staircase(40));
    if (block?.type !== "list") throw new Error("expected a list");
    expect(block.items).toHaveLength(40);
    expect(block.items.map((item) => item.text)).toEqual(Array.from({ length: 40 }, (_, level) => `nivel ${level}`));
    expect(listDepth(block.items)).toBe(MAX_LIST_DEPTH);
  });

  it("keeps lists up to the cap as they were, and siblings after a deep run go back to their own level", () => {
    const text = `${staircase(MAX_LIST_DEPTH)}\n- arriba\n  - debajo`;
    const [block] = parseBlocks(text);
    if (block?.type !== "list") throw new Error("expected a list");
    expect(block.items.map((item) => item.indent)).toEqual([...Array.from({ length: MAX_LIST_DEPTH }, (_, level) => level), 0, 2]);
  });

  it("5 000 levels parse in bounded time and nest no deeper than the cap", async () => {
    const text = staircase(5_000);
    const timed = await fastestRun(() => parseBlocks(text), 3);
    const [block] = timed.result;
    if (block?.type !== "list") throw new Error("expected a list");
    expect(block.items).toHaveLength(5_000);
    expect(listDepth(block.items)).toBe(MAX_LIST_DEPTH);
    expect(timed.ms).toBeLessThan(1_000);
  }, HEAVY_TEST_TIMEOUT_MS);
});

/** The S4 table separator pattern, as it was (S4-R3-03: quadratic on a long blank run). */
const TABLE_SEP_ORACLE = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;
const SEP_PIECES = ["|", "-", "--", ":", " ", "  ", "\t", "a", "\\|", " | ", ":-", "-:", " ", "　"] as const;

describe("parseBlocks: table separators (S4-R3-03)", () => {
  it("reads a separator line exactly as the old pattern did, on 20 000 seeded random lines", () => {
    const random = seededRandom(0x5eed_4303);
    for (let index = 0; index < 20_000; index += 1) {
      const line = Array.from({ length: randomInt(random, 0, 10) }, () => pick(random, SEP_PIECES)).join("");
      expect(isTableSeparator(line), JSON.stringify(line)).toBe(TABLE_SEP_ORACLE.test(line));
    }
  });

  it.each([
    ["blank run", (n: number): string => `a|b\n${" ".repeat(n)}x|-`],
    ["trailing spaces", (n: number): string => `a|b\n|-${" ".repeat(n)}x|`],
    ["tabs", (n: number): string => `a|b\n${"\t".repeat(n)}x|-`],
  ])("%s: 64 000 characters parse in under 50 ms and grow linearly", async (_name, build) => {
    const timed = await fastestRun(() => parseBlocks(build(64_000)), 50);
    expect(timed.ms).toBeLessThan(50);
    expect(growthRatio(build(64_000), build(256_000), (text) => parseBlocks(text), 9)).toBeLessThan(9);
  }, HEAVY_TEST_TIMEOUT_MS);
});
