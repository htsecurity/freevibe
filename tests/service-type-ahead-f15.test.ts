/**
 * F15 (web spec §1.4 one-activity rule): each queued item records the ChangeTracker's write count when
 * it was typed. A queued `!` that would run on the host after the AI wrote stops the drain: it and every
 * later item come back as one draft. Text, slash commands and a sandbox `!` drain as before.
 */
import { describe, expect, it } from "vitest";
import { isShellInput, TypeAheadQueue } from "../src/agent/service/type-ahead.js";
import { classifyInput } from "../src/app/slash.js";

const queued = (...items: readonly (readonly [string, number])[]): TypeAheadQueue => {
  const queue = new TypeAheadQueue();
  for (const [text, writes] of items) queue.push(text, writes);
  return queue;
};

describe("the held queued `!` (F15)", () => {
  it("holds a host `!` typed before a write, with every later item, as one draft", () => {
    const queue = queued(["!npm test", 0], ["/estado", 0], ["y luego despliega", 1]);
    expect(queue.take({ writes: 1, shellOnHost: true })).toEqual({ kind: "held", draft: "!npm test\n/estado\ny luego despliega" });
    expect(queue.items()).toEqual([]);
    expect(queue.take({ writes: 1, shellOnHost: true })).toBeUndefined();
  });

  it("drains what came before the `!` first, then holds from it on", () => {
    const queue = queued(["explica el test", 0], ["!npm test", 0], ["gracias", 0]);
    expect(queue.take({ writes: 2, shellOnHost: true })).toEqual({ kind: "item", text: "explica el test" });
    expect(queue.take({ writes: 2, shellOnHost: true })).toEqual({ kind: "held", draft: "!npm test\ngracias" });
  });

  it("runs a host `!` when nothing was written since it was typed", () => {
    const queue = queued(["!npm test", 3]);
    expect(queue.take({ writes: 3, shellOnHost: true })).toEqual({ kind: "item", text: "!npm test" });
  });

  it("runs a sandbox `!`, text and slash items as before after a write", () => {
    expect(queued(["!npm test", 0]).take({ writes: 5, shellOnHost: false })).toEqual({ kind: "item", text: "!npm test" });
    expect(queued(["/compactar", 0]).take({ writes: 5, shellOnHost: true })).toEqual({ kind: "item", text: "/compactar" });
    expect(queued(["sigue", 0]).take({ writes: 5, shellOnHost: true })).toEqual({ kind: "item", text: "sigue" });
  });

  it("recognises `!` input exactly as the input classifier does", () => {
    for (const text of ["!ls", "  !npm test", "!", "ls", "/estado", " ! echo"]) {
      expect(isShellInput(text)).toBe(classifyInput(text).kind === "shell");
    }
  });

  it("push without a count is a count of 0 (callers that track nothing)", () => {
    const queue = new TypeAheadQueue();
    queue.push("!npm test");
    expect(queue.take({ writes: 0, shellOnHost: true })).toEqual({ kind: "item", text: "!npm test" });
  });
});
