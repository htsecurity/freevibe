/**
 * SC-14 (web spec §3.3, RF-1): which answers a permission prompt offers is a core rule
 * (permissions/prompt-rules.ts), and the loop re-checks it before it acts on "allow-session". A forged
 * option 2 or 3 (an answer the card never offered) counts as "allow" once: the mode stays, no risk is
 * accepted and no grant is stored. The TUI view and the rule must agree on every fixture.
 */
import { describe, expect, it } from "vitest";
import { createChangeTracker } from "../src/agent/permissions/changes.js";
import { createGrantStore } from "../src/agent/permissions/grants.js";
import { offeredPermissionValues, sessionOptionOffered } from "../src/agent/permissions/prompt-rules.js";
import { applySessionAnswer } from "../src/agent/permissions/session-answer.js";
import type { PermissionMode, PermissionRequest } from "../src/agent/types.js";
import { permissionPrompt } from "../src/app/views/permission-prompt.js";
import { createTempProject } from "./helpers/temp-project.js";
import { hostSession, recordingHost, scriptedTransport, textAnswer, toolAnswer } from "./helpers/agent-fixtures.js";
import { commandRequest, fileRequest, RED_REQUEST, viewContext } from "./app-views-fixtures.js";

const ZWSP = "​";

type CommandRequest = Extract<PermissionRequest, { kind: "command" }>;

const afterChanges = (request: PermissionRequest): PermissionRequest => ({ ...(request as CommandRequest), afterChanges: true });
const withOtherAgent = (request: PermissionRequest): PermissionRequest => ({ ...(request as CommandRequest), otherAgent: true });

const FIXTURES: Readonly<Record<string, PermissionRequest>> = {
  "command red": RED_REQUEST,
  "command amber": commandRequest("npm install left-pad", { level: "amber", grantable: false }),
  "command other": commandRequest("npm test"),
  "command compound": commandRequest("npm test && npm run build", { compound: true, grantable: false }),
  "command invisible why": commandRequest("npm test", {}, `run the tests${ZWSP}`),
  "after changes": afterChanges(commandRequest("npm test")),
  "after changes, invisible why": afterChanges(commandRequest("npm test", {}, `tests${ZWSP}`)),
  "after changes, other agent": withOtherAgent(afterChanges(commandRequest("npm test"))),
  "file change": fileRequest(),
  "file new": fileRequest(undefined, "hola\n", "nuevo.txt"),
  "file invisible": fileRequest("a\n", `a${ZWSP}\n`),
};

describe("prompt rules (SC-14)", () => {
  it.each(Object.entries(FIXTURES))("the TUI view offers exactly the rule's values: %s", (_name, request) => {
    for (const lang of ["es", "en"] as const) {
      const prompt = permissionPrompt(request, viewContext(100, lang));
      expect(prompt.options.map((option) => option.value)).toEqual(offeredPermissionValues(request));
    }
  });

  it("offers the session option only where every rule allows it", () => {
    const offered = Object.fromEntries(Object.entries(FIXTURES).map(([name, request]) => [name, sessionOptionOffered(request)]));
    expect(offered).toEqual({
      "command red": false,
      "command amber": false,
      "command other": true,
      "command compound": false,
      "command invisible why": false,
      "after changes": true,
      "after changes, invisible why": false,
      "after changes, other agent": false,
      "file change": true,
      "file new": true,
      "file invisible": false,
    });
  });

  it("the dirty card keeps option 3 even for a command that is not grantable, unless another agent works there", () => {
    const notGrantable = afterChanges(commandRequest("npm test", { grantable: false }));
    expect(offeredPermissionValues(notGrantable)).toEqual(["deny", "allow", "allow-session"]);
    expect(offeredPermissionValues(withOtherAgent(notGrantable))).toEqual(["deny", "allow"]);
  });
});

describe("applySessionAnswer re-checks the offer (SC-14)", () => {
  function deps(mode: PermissionMode) {
    let current = mode;
    const changes = createChangeTracker(true);
    const grants = createGrantStore();
    return { changes, grants, mode: () => current, raiseToAutoEdit: () => { current = "auto-edit"; }, current: () => current };
  }

  it("a forged allow-session on a dangerous diff leaves the mode unchanged", () => {
    const d = deps("ask");
    expect(applySessionAnswer(FIXTURES["file invisible"] as PermissionRequest, d)).toBe("once");
    expect(d.current()).toBe("ask");
  });

  it("a real allow-session on a plain diff raises ask to auto-edit", () => {
    const d = deps("ask");
    expect(applySessionAnswer(FIXTURES["file change"] as PermissionRequest, d)).toBe("mode");
    expect(d.current()).toBe("auto-edit");
  });

  it("never accepts the risk for a dangerous dirty-card command or one with another agent", () => {
    for (const name of ["after changes, invisible why", "after changes, other agent"]) {
      const d = deps("auto");
      expect(applySessionAnswer(FIXTURES[name] as PermissionRequest, d)).toBe("once");
      expect(d.changes.changed()).toBe(true);
    }
    const d = deps("auto");
    expect(applySessionAnswer(FIXTURES["after changes"] as PermissionRequest, d)).toBe("risk");
    expect(d.changes.changed()).toBe(false);
  });

  it("stores no grant for a forged allow-session on a red command, and one for a plain command", () => {
    const d = deps("ask");
    expect(applySessionAnswer(RED_REQUEST, d)).toBe("once");
    expect(d.grants.has("rm -rf dist && git reset --hard")).toBe(false);
    expect(applySessionAnswer(FIXTURES["command other"] as PermissionRequest, d)).toBe("grant");
    expect(d.grants.has("npm test")).toBe(true);
  });
});

describe("the loop re-checks a forged allow-session (SC-14)", () => {
  it("a diff with an invisible character answered allow-session writes once and leaves ask mode", async () => {
    const project = await createTempProject();
    try {
      const host = recordingHost({ permission: () => ({ kind: "allow-session" }) });
      const transport = scriptedTransport([
        toolAnswer("alpha", [{ name: "write_file", args: { path: "a.txt", content: `hola${ZWSP}\n` } }]),
        textAnswer("alpha", "done"),
      ]);
      const session = await hostSession(project.root, transport, host, { mode: "ask" });
      await session.runTurn("write it", new AbortController().signal);
      expect(host.permissions()).toHaveLength(1);
      expect(session.mode()).toBe("ask");
    } finally {
      await project.cleanup();
    }
  });
});
