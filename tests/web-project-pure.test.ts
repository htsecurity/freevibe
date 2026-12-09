/**
 * Pure parts of the project page: the event-stream block parser (§2.7 frames and `: hb` heartbeats), the
 * four composer controls' live labels (owner rule, §12: Modo with the amber Auto chip, Esfuerzo, Modelo with
 * "Automático", where it runs; a neutral dash when the snapshot does not say), and the turn summary line.
 */
import { describe, expect, it } from "vitest";
import { controlsOf, summaryParts } from "../web/project/labels.js";
import { splitEvents } from "../web/project/stream-parse.js";

describe("event stream blocks", () => {
  it("returns complete data lines, keeps the rest, and sees heartbeats", () => {
    const first = splitEvents('id: 3\nevent: ev\ndata: {"seq":3}\n\n: hb\n\nid: 4\ndata: {"se');
    expect(first.datas).toEqual(['{"seq":3}']);
    expect(first.rest).toBe('id: 4\ndata: {"se');
    const second = splitEvents(`${first.rest}q":4}\r\n\r\n`);
    expect(second.datas).toEqual(['{"seq":4}']);
    expect(second.rest).toBe("");
  });
});

describe("the four controls", () => {
  it("label the live values and mark Auto on the host", () => {
    const controls = controlsOf({ model: "freevibe/agent", mode: "auto", effort: "high", chatOnly: false, running: false, turnRequests: 0 });
    expect(controls).toEqual({ mode: "modeAuto", autoHost: true, effort: "effortHigh", model: { key: "modelAuto" }, where: "locHost" });
    const sandboxed = controlsOf({ model: "alpha/alpha-coder", mode: "auto", sandbox: "offline", chatOnly: false, running: false, turnRequests: 0 });
    expect(sandboxed).toMatchObject({ autoHost: false, effort: undefined, model: { text: "alpha/alpha-coder" }, where: "locSandboxOffline" });
    expect(controlsOf(undefined)).toEqual({ mode: undefined, autoHost: false, effort: undefined, model: undefined, where: undefined });
  });

  it("never marks Auto on the host in chat-only, where no command runs (S6-R1-05)", () => {
    expect(controlsOf({ model: "freevibe/agent", mode: "auto", chatOnly: true, running: false, turnRequests: 0 }).autoHost).toBe(false);
  });
});

describe("the turn summary", () => {
  it("counts files, requests and commands and says how it ended", () => {
    expect(summaryParts({ requests: 7, filesChanged: [{ path: "a", added: 1, removed: 0 }, { path: "b", added: 1, removed: 0 }, { path: "c", added: 1, removed: 0 }], commandsRun: 0, ms: 42_000, stoppedBy: "done" }))
      .toEqual([["summaryFiles", { n: 3 }], ["summaryRequests", { n: 7 }], ["ms", 42_000], ["summaryDone"]]);
    expect(summaryParts({ requests: 1, filesChanged: [], commandsRun: 1, ms: 900, stoppedBy: "step-cap" }))
      .toEqual([["summaryRequest"], ["summaryCommand"], ["ms", 900], ["summaryOther", { r: "step-cap" }]]);
  });
});
