/**
 * session-factory.ts (web spec §1.2): the rules AppController.open applied inline, now shared by both
 * clients. Mode: Full ends with its session unless grants are kept, then the previous session's mode,
 * then the explicit --mode, then auto-edit in a sandbox, then the saved default. Model: the previous
 * session's, the explicit one, the project's pin, the coder role, DEFAULT_MODEL. Headless: a sandbox run
 * takes its mode (auto-edit by default), a host run only plan or ask. buildAgentSession wires the fallback
 * chain's session model and the late options to the session it creates.
 */
import { describe, expect, it } from "vitest";
import { DEFAULT_MODEL } from "../src/agent/loop.js";
import { headlessSessionMode, openingModeFor, sessionModelFor } from "../src/agent/service/session-factory.js";

describe("openingModeFor", () => {
  it.each([
    [{ previous: "full", preserveGrants: false, saved: "auto" }, "ask"],
    [{ previous: "full", preserveGrants: true, saved: "ask" }, "full"],
    [{ previous: "auto-edit", preserveGrants: false, explicit: "plan", saved: "ask" }, "auto-edit"],
    [{ explicit: "plan", sandbox: true, saved: "ask" }, "plan"],
    [{ sandbox: true, saved: "ask" }, "auto-edit"],
    [{ saved: "auto" }, "auto"],
  ] as const)("%o → %s", (input, mode) => {
    expect(openingModeFor({ preserveGrants: false, sandbox: false, ...input })).toBe(mode);
  });
});

describe("sessionModelFor", () => {
  it.each([
    [{ previous: "a/1", explicit: "b/2", projectModel: "c/3", coder: "d/4" }, "a/1"],
    [{ explicit: "b/2", projectModel: "c/3", coder: "d/4" }, "b/2"],
    [{ projectModel: "c/3", coder: "d/4" }, "c/3"],
    [{ coder: "d/4" }, "d/4"],
    [{}, DEFAULT_MODEL],
  ] as const)("%o → %s", (input, model) => {
    expect(sessionModelFor({ ...input, team: true })).toBe(model);
  });

  it.each([
    [{ previous: "freevibe/agent", explicit: "freevibe/agent-fast", projectModel: "freevibe/agent-local", coder: "d/4" }, "freevibe/agent-local"],
    [{ previous: "freevibe/agent", explicit: "freevibe/agent-fast", coder: "d/4" }, "d/4"],
    [{ projectModel: "ollama/qwen3", coder: "d/4" }, "ollama/qwen3"],
    [{ previous: "freevibe/agent", explicit: "b/2", coder: "d/4" }, "b/2"],
    [{ previous: "freevibe/agent-private", coder: "d/4" }, "freevibe/agent-private"],
    [{ projectModel: "freevibe/agent", coder: "d/4" }, "d/4"],
    [{ previous: "a/1", explicit: "b/2", coder: "d/4" }, "a/1"],
  ] as const)("with the team off a route other than Privado or the local route never counts: %o → %s", (input, model) => {
    expect(sessionModelFor({ ...input, team: false })).toBe(model);
  });
});

describe("headlessSessionMode", () => {
  it.each([
    ["sandbox", undefined, "auto-edit"],
    ["sandbox", "full", "full"],
    ["host", undefined, "ask"],
    ["host", "plan", "plan"],
    ["host", "full", "ask"],
    ["host", "auto", "ask"],
  ] as const)("%s %s → %s", (kind, mode, expected) => {
    expect(headlessSessionMode(kind, mode)).toBe(expected);
  });
});
