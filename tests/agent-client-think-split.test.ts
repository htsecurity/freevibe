import { describe, expect, it } from "vitest";
import { endThink, splitThink, THINK_START, type ThinkState } from "../src/agent/client/think-split.js";

interface Split {
  readonly text: string;
  readonly reasoning: string;
  /** Text as the caller saw it, piece by piece. */
  readonly textPieces: readonly string[];
}

function run(chunks: readonly string[]): Split {
  let state: ThinkState = THINK_START;
  let text = "";
  let reasoning = "";
  const textPieces: string[] = [];
  for (const chunk of [...chunks, null]) {
    const out = chunk === null ? endThink(state) : splitThink(state, chunk);
    state = out.state;
    text += out.text;
    reasoning += out.reasoning;
    if (out.text) textPieces.push(out.text);
  }
  return { text, reasoning, textPieces };
}

function everyTwoWaySplit(input: string): string[][] {
  const splits: string[][] = [[input], Array.from(input)];
  for (let cut = 1; cut < input.length; cut += 1) splits.push([input.slice(0, cut), input.slice(cut)]);
  return splits;
}

describe("think splitter", () => {
  it("moves a leading <think> block out of the visible text", () => {
    expect(run(["<think>plan the edit</think>\n\nDone."])).toMatchObject({ text: "\n\nDone.", reasoning: "plan the edit" });
  });

  it("gives the same result however the tags are cut across chunks", () => {
    const input = "  <think>step 1 < step 2</think>Hola <b>ñ</b>";
    for (const chunks of everyTwoWaySplit(input)) {
      expect(run(chunks)).toMatchObject({ text: "  Hola <b>ñ</b>", reasoning: "step 1 < step 2" });
    }
  });

  it("holds back only what could still become a tag", () => {
    const { textPieces } = run(["<thi", "s is text"]);
    expect(textPieces.join("")).toBe("<this is text");
    expect(run(["<", "think>x</think>y"])).toMatchObject({ text: "y", reasoning: "x" });
  });

  it("treats an unclosed <think> as reasoning to the end", () => {
    expect(run(["<think>never closed"])).toMatchObject({ text: "", reasoning: "never closed" });
    expect(run(["<think>cut mid tag </thi"])).toMatchObject({ text: "", reasoning: "cut mid tag </thi" });
  });

  it("keeps a <think> that appears after visible text, as code or prose", () => {
    const input = "Use `<think>` tags like <think>this</think>.";
    for (const chunks of everyTwoWaySplit(input)) expect(run(chunks)).toMatchObject({ text: input, reasoning: "" });
  });

  it("leaves a stray closing tag in the text", () => {
    expect(run(["a</think>b"])).toMatchObject({ text: "a</think>b", reasoning: "" });
  });

  it("flushes a held partial tag as text at the end", () => {
    expect(run(["<thin"])).toMatchObject({ text: "<thin", reasoning: "" });
  });

  it("does not change its input state (immutable updates)", () => {
    const before = THINK_START;
    const snapshot = JSON.stringify(before);
    splitThink(before, "<think>x");
    expect(JSON.stringify(before)).toBe(snapshot);
  });
});
