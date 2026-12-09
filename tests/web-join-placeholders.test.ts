/**
 * J2 (S8-R2-09): the lanes left `test.fixme` placeholders marked for the join (their title starts with the
 * join marker, and a comment above each says what was missing). After the join every one is a real test, so
 * `pnpm check` fails while any placeholder, or any marker comment, is left under tests/. The marker is
 * matched with a pattern so this file never matches itself.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const TESTS = join(import.meta.dirname);
const ROOT = join(TESTS, "..");
const MARKER = /\bJOIN\s*:/u;
const PLACEHOLDER = /\btest\.fixme\(\s*["'`]JOIN\s*:/u;

function sources(dir: string): readonly string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.(?:ts|mts|js|mjs)$/u.test(entry.name) ? [path] : [];
  });
}

function hits(pattern: RegExp): readonly string[] {
  return sources(TESTS).flatMap((file) =>
    readFileSync(file, "utf8").split("\n").flatMap((line, index) => (pattern.test(line) ? [`${relative(ROOT, file)}:${index + 1}`] : [])),
  );
}

describe("the join placeholders are gone (J2)", () => {
  it("no test.fixme marked for the join is left", () => {
    expect(hits(PLACEHOLDER)).toEqual([]);
  });

  it("no join marker comment is left either", () => {
    expect(hits(MARKER)).toEqual([]);
  });

  it("the pattern finds a placeholder written the way the lanes wrote them", () => {
    const sample = ["test", ".fixme(", '"JOI', 'N: x", async () => undefined);'].join("");
    expect(PLACEHOLDER.test(sample)).toBe(true);
  });
});
