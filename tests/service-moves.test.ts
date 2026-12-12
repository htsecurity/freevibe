import { describe, expect, it } from "vitest";
import * as appState from "../src/app/app-state.js";
import * as handoffShim from "../src/app/handoff.js";
import * as helperShim from "../src/app/helper-models.js";
import * as modes from "../src/app/modes.js";
import * as typeAheadShim from "../src/app/type-ahead.js";
import * as handoff from "../src/agent/service/handoff.js";
import * as helperPrivacy from "../src/agent/service/helper-privacy.js";
import * as sharedTypeAhead from "../src/agent/service/type-ahead.js";

/** Web spec §1.3: the moved modules keep a re-export at the old path for one release, so nothing else changes. */
describe("moved modules keep their old paths (re-export shims)", () => {
  it("helper-models re-exports helper-privacy", () => {
    expect(helperShim.helperModelFor).toBe(helperPrivacy.helperModelFor);
    expect(helperShim.helperModels).toBe(helperPrivacy.helperModels);
  });

  it("app/handoff re-exports the service handoff", () => {
    expect(Object.keys(handoffShim).sort()).toEqual(Object.keys(handoff).sort());
    for (const name of Object.keys(handoff) as (keyof typeof handoff)[]) expect(handoffShim[name]).toBe(handoff[name]);
  });

  it("app-state re-exports the mode helpers from modes.ts", () => {
    expect(appState.PERMISSION_MODES).toBe(modes.PERMISSION_MODES);
    expect(appState.nextMode).toBe(modes.nextMode);
    expect(appState.modeFor).toBe(modes.modeFor);
    expect(appState.hostModeAfterSandbox).toBe(modes.hostModeAfterSandbox);
  });

  it("the TUI queue is the shared queue plus its input-box wiring", () => {
    expect(new typeAheadShim.TypeAheadQueue()).toBeInstanceOf(sharedTypeAhead.TypeAheadQueue);
    expect(typeAheadShim.turnFinished).toBe(sharedTypeAhead.turnFinished);
  });
});

describe("modes.ts", () => {
  it("cycles the three basic modes and never reaches auto or full", () => {
    expect(modes.PERMISSION_MODES.map((mode) => modes.nextMode(mode))).toEqual(["auto-edit", "plan", "ask", "ask"]);
    expect(modes.CYCLE_MODES.map((mode) => modes.nextMode(mode))).toEqual(["auto-edit", "plan", "ask"]);
    expect(modes.nextMode("full")).toBe("ask");
  });

  it("reads mode names in both languages", () => {
    expect(["manual", "editar", "automático", "plan", "full"].map((name) => modes.modeFor(name))).toEqual(["ask", "auto-edit", "auto", "plan", undefined]);
  });
});

describe("shared type-ahead queue", () => {
  it("keeps order, ignores blanks and holds after an unfinished turn", () => {
    const queue = new sharedTypeAhead.TypeAheadQueue();
    queue.push("one");
    queue.push("  ");
    queue.push("/estado");
    expect(queue.items()).toEqual(["one", "/estado"]);
    expect(queue.holdAfter({ aborted: false, stoppedBy: "done" })).toBeUndefined();
    expect(queue.shift()).toBe("one");
    expect(queue.holdAfter({ aborted: true })).toBe("/estado");
    expect(queue.items()).toEqual([]);
    expect(queue.shift()).toBeUndefined();
  });
});
