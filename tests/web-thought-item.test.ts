/**
 * The transcript's thought block (P09, S6-R1-10): like the TUI's "Pensó 2,3 s · Ctrl+T", one block per
 * model step whose reasoning chunks add up, timed from the request (the `attempt` frame) to its last
 * chunk, as the service's thought log times it; and which thought from the end it is, for Alt+T's viewer.
 */
import { describe, expect, it } from "vitest";
import type { ProjectState, WireFrame } from "../src/web/protocol.js";
import { applyFrame, modelFromState, thoughtFromEnd, type ProjectModel } from "../web/project/model.js";

const state = {
  pid: "p1", name: "demo", displayPath: "~/demo", chatOnly: false, lastSeq: 0, transcript: [], pending: [], queue: [],
  session: { id: "s-one", resumed: false }, turn: undefined, snapshot: undefined,
} as unknown as ProjectState;

let seq = 0;
const agent = (at: number, event: Record<string, unknown>): WireFrame => ({ seq: ++seq, at, e: { type: "agent", event } } as unknown as WireFrame);
const fold = (frames: readonly WireFrame[]): ProjectModel => frames.reduce(applyFrame, modelFromState(state));
const thoughts = (model: ProjectModel) => model.items.filter((item) => item.kind === "thought");

describe("the thought block", () => {
  it("adds a step's chunks into one block timed from the request to the last chunk", () => {
    const model = fold([
      agent(1_000, { type: "step-start", step: 1 }),
      agent(1_000, { type: "attempt", n: 1, provider: "alpha", model: "a" }),
      agent(3_000, { type: "reasoning", chars: 10, text: "uno" }),
      agent(4_500, { type: "reasoning", chars: 5, text: "dos" }),
      // The held-back text's release frame carries no characters and does not move the clock.
      agent(9_000, { type: "reasoning", chars: 0, text: "uno dos" }),
    ]);
    expect(thoughts(model)).toEqual([expect.objectContaining({ chars: 15, ms: 3_500 })]);
  });

  it("keeps a step's thought one block even when text came between its chunks", () => {
    const model = fold([
      agent(0, { type: "step-start", step: 1 }),
      agent(100, { type: "reasoning", chars: 4 }),
      { seq: ++seq, at: 200, e: { type: "text", text: "hola" } } as unknown as WireFrame,
      agent(700, { type: "reasoning", chars: 6 }),
    ]);
    expect(thoughts(model)).toEqual([expect.objectContaining({ chars: 10, ms: 600 })]);
  });

  it("starts a new block on the next step and counts thoughts from the end for Alt+T", () => {
    const model = fold([
      agent(0, { type: "step-start", step: 1 }),
      agent(0, { type: "attempt", n: 1, provider: "alpha", model: "a" }),
      agent(2_000, { type: "reasoning", chars: 3 }),
      agent(2_100, { type: "step-start", step: 2 }),
      agent(2_100, { type: "attempt", n: 1, provider: "alpha", model: "a" }),
      agent(2_600, { type: "reasoning", chars: 3 }),
    ]);
    const blocks = thoughts(model);
    expect(blocks.map((item) => item.kind === "thought" && item.ms)).toEqual([2_000, 500]);
    expect(thoughtFromEnd(model.items, blocks[0]?.id ?? "")).toBe(2);
    expect(thoughtFromEnd(model.items, blocks[1]?.id ?? "")).toBe(1);
    expect(thoughtFromEnd(model.items, "nope")).toBe(1);
  });
});
