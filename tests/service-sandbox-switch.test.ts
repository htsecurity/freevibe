/**
 * Sandbox enter and exit in the service (web spec §7.1, §7.4, S9 "Service": moved from AppController into
 * SandboxControl, the mode changed only through the service's mode rules). Rule tests: nothing switches
 * while an activity runs; entering is the `sandbox-open` activity and abort cancels it without leaving a
 * sandbox open; a session opened first in the sandbox takes auto-edit and returns to the saved mode, a
 * mode the user picked survives; the mode rules see the host when they run (Full asks again there);
 * grants clear on Manual (S3-C1-03); the network fails closed; after close nothing reopens (S3-C1-04).
 */
import { describe, expect, it } from "vitest";
import { createAgentService, type AgentService } from "../src/agent/service/agent-service.js";
import type { OpenSandbox } from "../src/agent/service/sandbox-switch.js";
import { workspacePaths } from "../src/agent/sandbox/workspace/layout.js";
import { fakeSandboxExecutor } from "./helpers/fake-sandbox-executor.js";
import type { SandboxFailure } from "../src/agent/sandbox/types.js";
import type { PersistentSandboxResult } from "../src/agent/sandbox/manager.js";
import type { ServiceEvent } from "../src/agent/service/service-event.js";
import type { PermissionMode, Redactor } from "../src/agent/types.js";

const redactor: Redactor = { redact: (text) => text, redactCommandOutput: (text) => text, longestSecret: 0 };
const WEB = { id: "tab-1", kind: "web" } as const;

interface FakeSandbox {
  readonly handle: OpenSandbox;
  closes(): number;
}

function fakeSandbox(options: { readonly network?: "none" | "bridge"; readonly refuseNetwork?: boolean } = {}): FakeSandbox {
  let network = options.network ?? "none";
  let closes = 0;
  const handle: OpenSandbox = {
    ok: true,
    executor: fakeSandboxExecutor({ root: "/copy", projectRoot: "/project" }).executor,
    paths: workspacePaths("sbx-test"),
    manifest: { v: 1, id: "sbx-test", projectRoot: "/project", createdAt: 0, entries: [], excluded: [], ignoreFiles: [] },
    networkMode: () => network,
    setNetwork: async (mode: "none" | "bridge") => {
      if (options.refuseNetwork === true) return false;
      network = mode;
      return true;
    },
    recheck: async () => true,
    close: async () => { closes += 1; },
  };
  return { handle, closes: () => closes };
}

type Opener = (request: { readonly network: string; readonly signal?: AbortSignal }) => Promise<PersistentSandboxResult>;

function rig(options: { readonly saved?: PermissionMode; readonly explicit?: boolean; readonly opener?: Opener; readonly chatOnly?: boolean; readonly reopenFails?: boolean } = {}) {
  let mode: PermissionMode | undefined;
  let grants: readonly string[] = [];
  let reopens = 0;
  const executors: string[] = [];
  const local: ServiceEvent[] = [];
  const sandbox = fakeSandbox();
  const opens: Array<{ readonly network: string }> = [];
  const opener: Opener = options.opener ?? (async (request) => { opens.push({ network: request.network }); return sandbox.handle; });
  const ref: { service?: AgentService } = {};
  const where = (): "host" | "sandbox" => (ref.service?.sandbox.current() === undefined ? "host" : "sandbox");
  const service = createAgentService({
    scope: { kind: "project", pid: "p1" }, redactor: () => redactor, timeZone: "UTC",
    quotaFacts: (_question, at) => ({ model: "kilo/m", waitUntil: { at, basis: "freevibe" }, addKeySuggestions: [] }),
    local: { onServiceEvent: (event) => local.push(event) },
    modes: {
      current: () => mode, apply: (next) => { mode = next; }, executor: where, chatOnly: options.chatOnly === true,
      clearGrants: () => { const cleared = grants.length; grants = []; return cleared; },
    },
    sandbox: {
      root: "/project", chatOnly: options.chatOnly === true, gatewayPort: () => 4141,
      open: async (request) => opener({ network: request.network === "bridge" ? "online" : "offline", ...(request.signal ? { signal: request.signal } : {}) }),
      session: {
        // The client's reopen: the first open takes the sandbox's auto-edit unless a mode was named (openingModeFor).
        reopen: async () => {
          reopens += 1;
          if (options.reopenFails === true && where() === "sandbox") throw new Error("session could not open");
          executors.push(where());
          if (mode === undefined) mode = options.explicit === true ? "ask" : where() === "sandbox" ? "auto-edit" : options.saved ?? "ask";
        },
        savedNetwork: () => "offline",
        savedMode: () => (options.saved === "full" || options.saved === "accept-all" ? "ask" : options.saved ?? "ask"),
        explicitMode: () => options.explicit === true,
      },
    },
  });
  ref.service = service;
  const notices = (kind: string): number => local.filter((event) => event.type === "notice" && event.notice.kind === kind).length;
  return {
    service, sandbox, opens, notices, local,
    mode: () => mode,
    setGrants: (next: readonly string[]) => { grants = next; },
    grants: () => grants,
    reopens: () => reopens,
    executors,
  };
}

/** Holds an activity open until `release` is called. */
function holdActivity(service: AgentService): { readonly release: () => void; readonly done: Promise<void> } {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const done = service.runActivity("turn", () => gate);
  return { release, done };
}

describe("entering the sandbox through the service", () => {
  it("opens with the saved network, reopens the session inside it, and a first session takes the sandbox's auto-edit", async () => {
    const r = rig({ saved: "ask" });
    const entered = await r.service.sandbox.enter();
    expect(entered).toEqual({ status: "entered", network: "offline", requested: "offline" });
    expect(r.opens).toEqual([{ network: "offline" }]);
    expect(r.executors).toEqual(["sandbox"]);
    expect(r.mode()).toBe("auto-edit");
    expect(r.service.sandbox.network()).toBe("offline");
  });

  it("runs as the sandbox-open activity, so abort() cancels a slow start: nothing stays open and nothing reopens", async () => {
    const sandbox = fakeSandbox();
    let started: () => void = () => undefined;
    const opening = new Promise<void>((resolve) => { started = resolve; });
    const r = rig({
      opener: (request) => new Promise((resolve) => {
        started();
        request.signal?.addEventListener("abort", () => resolve(sandbox.handle));
      }),
    });
    const kinds: string[] = [];
    r.service.subscribe((frame) => { if (frame.e.type === "activity" && frame.e.state === "start") kinds.push(frame.e.kind); });
    const entering = r.service.sandbox.enter();
    await opening;
    expect(r.service.activity()).toBe("sandbox-open");
    r.service.abort();
    await expect(entering).resolves.toEqual({ status: "cancelled" });
    expect(kinds).toEqual(["sandbox-open"]);
    expect(r.service.sandbox.current()).toBeUndefined();
    expect(sandbox.closes()).toBe(1);
    expect(r.reopens()).toBe(0);
  });

  it("is refused while an activity runs (a web route can arrive mid-turn), and in a chat-only workspace", async () => {
    const r = rig();
    const held = holdActivity(r.service);
    await expect(r.service.sandbox.enter()).resolves.toEqual({ status: "refused", reason: "busy" });
    expect(r.opens).toEqual([]);
    held.release();
    await held.done;
    const chat = rig({ chatOnly: true });
    await expect(chat.service.sandbox.enter()).resolves.toEqual({ status: "refused", reason: "chat-only" });
    expect(chat.opens).toEqual([]);
  });

  it("reports a failure kind and an in-use sandbox without opening anything", async () => {
    const failure: SandboxFailure = { kind: "image-missing" };
    const failed = rig({ opener: async () => ({ ok: false, failure }) });
    await expect(failed.service.sandbox.enter()).resolves.toEqual({ status: "failed", failure });
    expect(failed.service.sandbox.current()).toBeUndefined();
    const inUse = { pid: 7, started: 0 } as never;
    const busy = rig({ opener: async () => ({ ok: false, inUse }) });
    await expect(busy.service.sandbox.enter()).resolves.toEqual({ status: "in-use", inUse });
  });
});

describe("leaving the sandbox through the service's mode rules", () => {
  it("the sandbox's own auto-edit returns to the saved mode; grants given inside are cleared on Manual; the session reopens on the host", async () => {
    const r = rig({ saved: "ask" });
    await r.service.sandbox.enter();
    r.setGrants(["npm test"]);
    await expect(r.service.sandbox.exit()).resolves.toEqual({ status: "left", mode: "ask" });
    expect(r.mode()).toBe("ask");
    expect(r.grants()).toEqual([]);
    expect(r.notices("grants-cleared")).toBe(1);
    expect(r.executors).toEqual(["sandbox", "host"]);
    expect(r.sandbox.closes()).toBe(1);
  });

  it("a mode the user picked inside survives; Auto on the host is announced once after the reopen", async () => {
    const r = rig({ saved: "ask" });
    await r.service.sandbox.enter();
    await r.service.setMode("auto", WEB);
    expect(r.notices("auto-host")).toBe(0);
    await r.service.sandbox.exit();
    expect(r.mode()).toBe("auto");
    expect(r.notices("auto-host")).toBe(1);
  });

  it("the mode rules see the host: Full inside drops to Manual, and Full asks for consent again on the host", async () => {
    const r = rig({ saved: "auto-edit" });
    await r.service.sandbox.enter();
    await expect(r.service.setMode("full", WEB)).resolves.toEqual({ status: "applied" });
    await r.service.sandbox.exit();
    expect(r.mode()).toBe("ask");
    const asked = await r.service.setMode("full", WEB);
    expect(asked.status).toBe("awaiting-consent");
  });

  it("is refused while an activity runs: the executor never changes under a running turn", async () => {
    const r = rig();
    await r.service.sandbox.enter();
    const held = holdActivity(r.service);
    await expect(r.service.sandbox.exit()).resolves.toEqual({ status: "refused", reason: "busy" });
    expect(r.service.sandbox.current()).toBeDefined();
    held.release();
    await held.done;
    await expect(r.service.sandbox.exit()).resolves.toMatchObject({ status: "left" });
  });

  it("close() closes the open sandbox, reopens nothing on the host, and Full never stays (S3-C1-04)", async () => {
    const r = rig({ saved: "auto" });
    await r.service.sandbox.enter();
    await r.service.setMode("full", WEB);
    const reopens = r.reopens();
    await r.service.close();
    expect(r.mode()).toBe("ask");
    expect(r.sandbox.closes()).toBe(1);
    expect(r.service.sandbox.current()).toBeUndefined();
    expect(r.reopens()).toBe(reopens);
    await expect(r.service.sandbox.exit()).resolves.toEqual({ status: "not-open" });
    await expect(r.service.sandbox.enter()).resolves.toEqual({ status: "refused", reason: "closed" });
    expect(r.reopens()).toBe(reopens);
  });

  it("with no sandbox open it says so", async () => {
    const r = rig();
    await expect(r.service.sandbox.exit()).resolves.toEqual({ status: "not-open" });
  });
});

describe("a session that cannot reopen inside the sandbox", () => {
  it("leaves nothing open and nothing saying sandbox: the error reaches the caller, the switch reads host", async () => {
    const r = rig({ reopenFails: true });
    await expect(r.service.sandbox.enter()).rejects.toThrow("session could not open");
    expect(r.service.sandbox.current()).toBeUndefined();
    expect(r.service.sandbox.network()).toBeUndefined();
    expect(r.sandbox.closes()).toBe(1);
    expect(r.service.activity()).toBeUndefined();
  });
});

describe("the sandbox network", () => {
  it("changes live and reopens the session (its tools read the network)", async () => {
    const r = rig();
    await r.service.sandbox.enter();
    await expect(r.service.sandbox.setNetwork("online")).resolves.toEqual({ status: "applied", network: "online" });
    expect(r.service.sandbox.network()).toBe("online");
    expect(r.reopens()).toBe(2);
  });

  it("fails closed: a refused change keeps the current network", async () => {
    const refusing = fakeSandbox({ refuseNetwork: true });
    const r = rig({ opener: async () => refusing.handle });
    await r.service.sandbox.enter();
    await expect(r.service.sandbox.setNetwork("online")).resolves.toEqual({ status: "network-refused", network: "offline", requested: "online" });
    expect(r.service.sandbox.network()).toBe("offline");
    expect(r.reopens()).toBe(1);
  });

  it("waits for the activity and needs an open sandbox", async () => {
    const r = rig();
    await expect(r.service.sandbox.setNetwork("online")).resolves.toEqual({ status: "not-open" });
    await r.service.sandbox.enter();
    const held = holdActivity(r.service);
    await expect(r.service.sandbox.setNetwork("online")).resolves.toEqual({ status: "refused", reason: "busy" });
    held.release();
    await held.done;
  });
});
