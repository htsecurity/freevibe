import { describe, expect, it } from "vitest";
import { TypeAheadQueue } from "../src/app/type-ahead.js";
import { classifyInput } from "../src/app/slash.js";
import type { InputResult } from "../src/tui/screen.js";
import { plain } from "./app-views-fixtures.js";

const box = (text: string) => async (): Promise<InputResult> => ({ kind: "submit", text });

describe("type-ahead queue", () => {
  it("sends queued messages in order before opening the input box again", async () => {
    const queue = new TypeAheadQueue();
    queue.push("first");
    queue.push("/estado");
    expect(await queue.next(box("typed"))).toEqual({ kind: "submit", text: "first" });
    expect(await queue.next(box("typed"))).toEqual({ kind: "submit", text: "/estado" });
    expect(await queue.next(box("typed"))).toEqual({ kind: "submit", text: "typed" });
  });

  it("runs a queued slash command through the normal classifier", async () => {
    const queue = new TypeAheadQueue();
    queue.push("/estado");
    const input = await queue.next(box("unused"));
    expect(input.kind === "submit" ? classifyInput(input.text) : undefined).toMatchObject({ kind: "slash", name: "/estado", known: true });
  });

  it("ignores blank messages", async () => {
    const queue = new TypeAheadQueue();
    queue.push("   ");
    expect(queue.previews()).toEqual([]);
    expect(await queue.next(box("typed"))).toEqual({ kind: "submit", text: "typed" });
  });

  it("previews each message on one sanitized row", () => {
    const queue = new TypeAheadQueue();
    queue.push("fix\nthe \x1b[31mtests\x1b[0m");
    expect(plain(queue.previews())).toEqual(["fix the tests"]);
  });
});

describe("queued messages after a turn that did not finish (review: Esc still sent them)", () => {
  const queued = (...texts: readonly string[]): TypeAheadQueue => {
    const queue = new TypeAheadQueue();
    for (const text of texts) queue.push(text);
    return queue;
  };

  it.each([
    ["Esc (aborted)", { aborted: true, stoppedBy: "user" as const }],
    ["a denied prompt", { aborted: false, stoppedBy: "user" as const }],
    ["an error", { aborted: false, stoppedBy: "error" as const }],
    ["a thrown error", { aborted: false, threw: true }],
    ["the budget", { aborted: false, stoppedBy: "budget" as const }],
  ])("after %s, holds them back as one editable draft instead of sending them", async (_name, outcome) => {
    const queue = queued("now remove the old files", "/estado");
    expect(queue.holdAfter(outcome)).toBe("now remove the old files\n/estado");
    expect(queue.previews()).toEqual([]);
    expect(await queue.next(box("typed"))).toEqual({ kind: "submit", text: "typed" });
  });

  it("sends them as before when the turn finished", async () => {
    const queue = queued("next");
    expect(queue.holdAfter({ aborted: false, stoppedBy: "done" })).toBeUndefined();
    expect(await queue.next(box("typed"))).toEqual({ kind: "submit", text: "next" });
  });

  it("holds nothing when nothing was queued", () => {
    expect(new TypeAheadQueue().holdAfter({ aborted: true, stoppedBy: "user" })).toBeUndefined();
  });
});
