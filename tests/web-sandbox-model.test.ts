/**
 * The sandbox switch's pure rules (web spec §7.1, §7.3, owner rule §12): where the switch stands comes
 * from the live snapshot, never a default; each choice asks the server for one move or none; a progress
 * frame gives its line; each of the 15 failure kinds offers only the action that kind has; the wire
 * checks keep the server's values and drop anything unknown.
 */
import { describe, expect, it } from "vitest";
import type { StatusWire } from "../src/web/protocol.js";
import type { SandboxFailureKindWire, SandboxLastWire } from "../src/web/sandbox-wire.js";
import {
  applyStartOf, availabilityOf, DOCKER_DESKTOP_URL, enterAcceptedOf, exitOf, failureActions, INSTALL_COMMAND, moveOf, networkOf, progressKey,
  sandboxStateOf, whereOf, type Place, type Where,
} from "../web/project/sandbox-model.js";
import { fileDiffOf } from "../web/project/sandbox-model.js";

const status = (sandbox: StatusWire["sandbox"]): StatusWire => ({ sandbox } as unknown as StatusWire);
const text = { es: "no", en: "no" } as const;
const failed = (kind: SandboxFailureKindWire): SandboxLastWire => ({ status: "failed", kind, text });

describe("where the switch stands", () => {
  it("is unknown until a snapshot arrives, the host without a sandbox, and the network of an open one", () => {
    expect(whereOf(undefined, false)).toBe("unknown");
    expect(whereOf(status(undefined), false)).toBe("host");
    expect(whereOf(status("offline"), false)).toBe("offline");
    expect(whereOf(status("online"), false)).toBe("online");
  });

  it("is opening while the server says a start is under way, whatever the snapshot", () => {
    expect(whereOf(undefined, true)).toBe("opening");
    expect(whereOf(status("online"), true)).toBe("opening");
  });
});

describe("the move each choice asks for", () => {
  const cases: readonly (readonly [Where, Place, ReturnType<typeof moveOf>])[] = [
    ["host", "host", undefined],
    ["host", "offline", { kind: "enter", network: "offline" }],
    ["host", "online", { kind: "enter", network: "online" }],
    ["offline", "host", { kind: "exit" }],
    ["online", "host", { kind: "exit" }],
    ["offline", "online", { kind: "network", network: "online" }],
    ["online", "offline", { kind: "network", network: "offline" }],
    ["offline", "offline", undefined],
    ["online", "online", undefined],
    ["opening", "host", undefined],
    ["opening", "online", undefined],
    ["unknown", "offline", undefined],
  ];
  it.each(cases)("from %s choosing %s", (where, place, move) => {
    expect(moveOf(where, place)).toEqual(move);
  });
});

describe("the progress line of a sandbox-progress frame", () => {
  it("names the probe, the queue and the container start", () => {
    expect(progressKey({ kind: "probe-start" })).toBe("sbxProbe");
    expect(progressKey({ kind: "probe-done", ok: true })).toBe("sbxProbeOk");
    expect(progressKey({ kind: "command-container", state: "queued" })).toBe("sbxQueued");
    expect(progressKey({ kind: "command-container", state: "created" })).toBe("sbxStarting");
  });

  it("has no line for a failed probe or an unknown event", () => {
    expect(progressKey({ kind: "probe-done", ok: false })).toBeUndefined();
    expect(progressKey({ kind: "other" })).toBeUndefined();
    expect(progressKey("probe-start")).toBeUndefined();
  });
});

describe("what each failure card offers (§7.3)", () => {
  it("no engine: the install command, the Docker Desktop link and a retry", () => {
    expect(failureActions(failed("no-engine"))).toEqual({ install: INSTALL_COMMAND, dockerLink: DOCKER_DESKTOP_URL, retry: "sbxRetry" });
    expect(INSTALL_COMMAND).toBe("brew install colima docker");
    expect(DOCKER_DESKTOP_URL.startsWith("https://www.docker.com/")).toBe(true);
  });

  it("a lost sandbox enters again; a missing or stale image prepares and enters", () => {
    expect(failureActions(failed("lost"))).toEqual({ retry: "sbxReenter" });
    expect(failureActions(failed("image-missing"))).toEqual({ retry: "sbxPrepare" });
    expect(failureActions(failed("image-mismatch"))).toEqual({ retry: "sbxPrepare" });
  });

  it("transient kinds retry; the ones a retry cannot fix offer nothing but closing", () => {
    for (const kind of ["engine-stopped", "remote-engine", "probe", "copy-changed", "busy", "vm-busy"] as const) expect(failureActions(failed(kind))).toEqual({ retry: "sbxRetry" });
    for (const kind of ["unsupported-arch", "unattended-unavailable", "folder", "copy-too-large", "disk-space"] as const) expect(failureActions(failed(kind))).toEqual({});
  });

  it("a folder in use by another session retries; an unexpected error offers nothing", () => {
    expect(failureActions({ status: "in-use", text })).toEqual({ retry: "sbxRetry" });
    expect(failureActions({ status: "error", text })).toEqual({});
    expect(failureActions({ status: "cancelled" })).toEqual({});
  });
});

describe("the wire checks", () => {
  it("keeps a full sandbox state and its last failure", () => {
    const wire = { on: false, opening: false, existingCopy: true, chatOnly: false, last: { status: "failed", kind: "no-engine", text } };
    expect(sandboxStateOf(wire)).toEqual(wire);
    expect(sandboxStateOf({ ...wire, network: "online", on: true })).toMatchObject({ on: true, network: "online" });
  });

  it("keeps the open sandbox's tier, grade and last command (S9b P59 P62)", () => {
    const wire = { on: true, opening: false, existingCopy: true, chatOnly: false, network: "offline", tier: "colima", grade: "attended", lastCommand: "npm test" };
    expect(sandboxStateOf(wire)).toEqual(wire);
    expect(sandboxStateOf({ ...wire, tier: 3, lastCommand: null })).toEqual({ on: true, opening: false, existingCopy: true, chatOnly: false, network: "offline", grade: "attended" });
  });

  it("reads one file's review diff or why it is not shown (S9b P64)", () => {
    const lines = [{ kind: "remove", line: 1, text: "a" }, { kind: "add", line: 1, text: "b" }];
    expect(fileDiffOf({ status: "ok", diff: { path: "a.ts", lines: [...lines, { kind: "odd", line: 2, text: "c" }] } })).toEqual({ status: "ok", lines });
    expect(fileDiffOf({ status: "unavailable", path: "b.bin", reason: "binary" })).toEqual({ status: "unavailable", reason: "binary" });
    expect(fileDiffOf({ status: "unavailable", reason: "huge" })).toBeUndefined();
    expect(fileDiffOf({ status: "ok" })).toBeUndefined();
  });

  it("drops an unknown failure kind or network instead of guessing", () => {
    const base = { on: false, opening: false, existingCopy: false, chatOnly: false };
    expect(sandboxStateOf({ ...base, last: { status: "failed", kind: "made-up", text } })).toEqual(base);
    expect(sandboxStateOf({ ...base, network: "lan" })).toEqual(base);
    expect(sandboxStateOf({ ...base, on: "yes" })).toBeUndefined();
    expect(sandboxStateOf(null)).toBeUndefined();
  });

  it("checks availability, enter, exit, network and apply answers", () => {
    const availability = { engine: "colima", vm: "running", canGoOnline: true, platform: "darwin", arch: "arm64" };
    expect(availabilityOf(availability)).toEqual(availability);
    expect(availabilityOf({ ...availability, engine: "podman" })).toBeUndefined();
    expect(enterAcceptedOf({ accepted: "started" })).toEqual({ accepted: "started" });
    expect(enterAcceptedOf({ accepted: "maybe" })).toBeUndefined();
    expect(exitOf({ mode: "ask" })).toEqual({ mode: "ask" });
    expect(exitOf({ mode: "yolo" })).toBeUndefined();
    expect(networkOf({ network: "offline" })).toEqual({ network: "offline" });
    expect(applyStartOf({ status: "awaiting-consent", promptId: "p1" })).toEqual({ status: "awaiting-consent", promptId: "p1" });
    expect(applyStartOf({ status: "empty" })).toEqual({ status: "empty" });
    expect(applyStartOf({ status: "awaiting-consent" })).toBeUndefined();
  });
});
