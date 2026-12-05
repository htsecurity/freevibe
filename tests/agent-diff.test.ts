/**
 * Myers line diff (spec §2.6, §12.1): applying the diff reproduces the target, for the raw edit
 * script and for the unified hunks the permission prompt shows.
 */
import { describe, expect, it } from "vitest";
import { CR_MARK, applyFileDiff, applyOps, buildFileDiff, diffLines, diffViewLines } from "../src/agent/diff.js";

/** Small deterministic PRNG (mulberry32), so failures reproduce. */
function prng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

const ALPHABET = ["a", "b", "c", "d", "", "  x", "}"];

function randomLines(random: () => number, max: number): string[] {
  return Array.from({ length: Math.floor(random() * max) }, () => ALPHABET[Math.floor(random() * ALPHABET.length)] ?? "a");
}

function mutate(random: () => number, lines: readonly string[]): string[] {
  const out = [...lines];
  const edits = Math.floor(random() * 6);
  for (let i = 0; i < edits; i += 1) {
    const at = Math.floor(random() * (out.length + 1));
    const roll = random();
    if (roll < 0.4) out.splice(at, 0, ALPHABET[Math.floor(random() * ALPHABET.length)] ?? "z");
    else if (roll < 0.8) out.splice(at, 1);
    else out.splice(at, 1, `changed ${i}`);
  }
  return out;
}

describe("diffLines property: applying the diff reproduces the target", () => {
  it("holds for 2,000 random pairs (independent and related)", () => {
    const random = prng(20261204);
    for (let run = 0; run < 2_000; run += 1) {
      const a = randomLines(random, 30);
      const b = run % 2 === 0 ? randomLines(random, 30) : mutate(random, a);
      const ops = diffLines(a, b);
      expect(applyOps(a, ops)).toEqual(b);
    }
  });

  it("is minimal on simple cases", () => {
    const ops = diffLines(["a", "b", "c"], ["a", "x", "c"]);
    expect(ops.filter((op) => op.kind !== "equal")).toEqual([
      { kind: "delete", text: "b" },
      { kind: "insert", text: "x" },
    ]);
    expect(diffLines([], [])).toEqual([]);
    expect(diffLines(["a"], [])).toEqual([{ kind: "delete", text: "a" }]);
  });

  it("stays correct when the edit distance cap is hit", () => {
    const a = Array.from({ length: 300 }, (_, i) => `a${i}`);
    const b = Array.from({ length: 300 }, (_, i) => `b${i}`);
    const ops = diffLines(a, b, 10);
    expect(applyOps(a, ops)).toEqual(b);
  });

  it("handles a 20,000-line file with scattered edits quickly", () => {
    const a = Array.from({ length: 20_000 }, (_, i) => `line ${i}`);
    const b = a.map((line, i) => (i % 500 === 0 ? `${line} changed` : line));
    const started = performance.now();
    const ops = diffLines(a, b);
    expect(performance.now() - started).toBeLessThan(2_000);
    expect(applyOps(a, ops)).toEqual(b);
  });
});

describe("buildFileDiff hunks", () => {
  it("reproduces the target from the old text plus the hunks (random property)", () => {
    const random = prng(42);
    for (let run = 0; run < 1_000; run += 1) {
      const a = randomLines(random, 40);
      const b = mutate(random, a);
      const diff = buildFileDiff("f.txt", a.join("\n"), b.join("\n"));
      const view = diffViewLines(a.join("\n"), b.join("\n"));
      expect(applyFileDiff(view.before, diff.lines)).toEqual(view.after);
    }
  });

  it("numbers context and added lines in the new file, removed lines in the old file, with 3 lines of context", () => {
    const before = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "10"].join("\n") + "\n";
    const after = ["1", "2", "3", "4", "five", "SIX", "6", "7", "8", "9", "10"].join("\n") + "\n";
    const diff = buildFileDiff("a.txt", before, after);
    expect(diff).toMatchObject({ path: "a.txt", added: 2, removed: 1, isNewFile: false });
    expect(diff.lines).toEqual([
      { kind: "context", line: 2, text: "2" },
      { kind: "context", line: 3, text: "3" },
      { kind: "context", line: 4, text: "4" },
      { kind: "remove", line: 5, text: "5" },
      { kind: "add", line: 5, text: "five" },
      { kind: "add", line: 6, text: "SIX" },
      { kind: "context", line: 7, text: "6" },
      { kind: "context", line: 8, text: "7" },
      { kind: "context", line: 9, text: "8" },
    ]);
  });

  it("marks new files and keeps CRLF out of an ordinary diff", () => {
    const created = buildFileDiff("new.ts", undefined, "a\nb\n");
    expect(created).toMatchObject({ isNewFile: true, added: 2, removed: 0 });
    expect(buildFileDiff("crlf.txt", "a\r\nb\r\n", "a\r\nB\r\n").lines).toEqual([
      { kind: "context", line: 1, text: "a" },
      { kind: "remove", line: 2, text: "b" },
      { kind: "add", line: 2, text: "B" },
    ]);
  });

  it("never shows an empty diff when only line endings or the final newline change (T5)", () => {
    const toCrlf = buildFileDiff("run.sh", "#!/bin/sh\necho hi\n", "#!/bin/sh\r\necho hi\r\n");
    expect(toCrlf).toMatchObject({ added: 2, removed: 2 });
    expect(toCrlf.lines.filter((line) => line.kind === "add").map((line) => line.text)).toEqual([`#!/bin/sh${CR_MARK}`, `echo hi${CR_MARK}`]);
    const toLf = buildFileDiff("crlf.txt", "a\r\nb\r\n", "a\nb\n");
    expect(toLf).toMatchObject({ added: 2, removed: 2 });
    expect(buildFileDiff("x", "a\nb", "a\nb\n")).toMatchObject({ added: 1, removed: 0, lines: [{ kind: "context", line: 1, text: "a" }, { kind: "context", line: 2, text: "b" }, { kind: "add", line: 3, text: "" }] });
    expect(buildFileDiff("x", "a\nb\n", "a\nb")).toMatchObject({ added: 0, removed: 1 });
    expect(buildFileDiff("x", "same\n", "same\n").lines).toEqual([]);
  });

  it("refuses hunks that do not belong to the old text", () => {
    const diff = buildFileDiff("x", "a\nb\nc\n", "a\nB\nc\n");
    expect(() => applyFileDiff(["q", "r", "s"], diff.lines)).toThrow();
  });
});
