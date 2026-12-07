import { describe, expect, it } from "vitest";
import { classifyCommand } from "../src/agent/permissions/classify.js";
import { createGrantStore, type GrantStore } from "../src/agent/permissions/grants.js";
import {
  PLAN_MODE_COMMAND_REFUSAL,
  PLAN_MODE_EDIT_REFUSAL,
  commandDecision,
  fileDecision,
  grantFromDecision,
} from "../src/agent/permissions/policy.js";
import type { HostExecutor } from "../src/agent/sandbox/types.js";
import type { AnswerOrigin, CommandClassification, HostToolContext, PermissionMode, PermissionRequest, Redactor } from "../src/agent/types.js";

const ROOT = "/fake-project-root";
const passthrough: Redactor = { redact: (text) => text, redactCommandOutput: (text) => text, longestSecret: 0 };
const hostExecutor: HostExecutor = {
  kind: "host",
  root: ROOT,
  shellLabel: "bash",
  run: () => Promise.reject(new Error("policy tests never run commands")),
};

function hostContext(mode: PermissionMode): HostToolContext {
  return { root: ROOT, signal: new AbortController().signal, mode, outBudgetChars: 8_000, redactor: passthrough, executor: hostExecutor };
}

function decide(command: string, mode: PermissionMode, grants: GrantStore = createGrantStore()): string {
  const classification = classifyCommand(command, { shell: "bash", root: ROOT, fullGrammar: mode === "full" });
  return commandDecision({ context: hostContext(mode), command, classification, grants }).kind;
}

const MODES: readonly PermissionMode[] = ["ask", "auto-edit", "plan"];

describe("mode × tool matrix (§5.1), host session", () => {
  it.each([
    // [command, ask, auto-edit, plan]
    ["pwd", "run", "run", "run"],
    ["git --version", "run", "run", "run"],
    // Not auto-run any more: it opens the repository, whose config can run programs (review blocker).
    ["git status", "ask", "ask", "refuse"],
    ["npm test", "ask", "ask", "refuse"],
    ["curl https://x", "ask", "ask", "refuse"],
    ["rm -rf dist", "ask", "ask", "refuse"],
    ["npm test | tail", "ask", "ask", "refuse"],
    ["cat .env", "ask", "ask", "refuse"],
  ])("%s", (command, ask, autoEdit, plan) => {
    expect(MODES.map((mode) => decide(command, mode))).toEqual([ask, autoEdit, plan]);
  });

  it("plan mode refuses commands off the auto-run list with a message for the model", () => {
    const classification = classifyCommand("npm test", { shell: "bash", root: ROOT });
    const decision = commandDecision({ context: hostContext("plan"), command: "npm test", classification, grants: createGrantStore() });
    expect(decision).toEqual({ kind: "refuse", reason: PLAN_MODE_COMMAND_REFUSAL });
  });

  it.each([
    ["read", "ask", "auto"],
    ["read", "auto-edit", "auto"],
    ["read", "plan", "auto"],
    ["write", "ask", "ask"],
    ["write", "auto-edit", "auto"],
    ["write", "plan", "refuse"],
  ] as const)("%s in %s mode: %s", (tool, mode, expected) => {
    expect(fileDecision(hostContext(mode), tool).kind).toBe(expected);
  });

  it("plan mode refuses edits with the §5.1 sentence", () => {
    expect(fileDecision(hostContext("plan"), "write")).toEqual({ kind: "refuse", reason: PLAN_MODE_EDIT_REFUSAL });
  });
});

describe("session grants (§5.2)", () => {
  it("a granted exact command runs; nothing else does", () => {
    const grants = createGrantStore();
    grants.add("npm test");
    expect(decide("npm test", "ask", grants)).toBe("run");
    expect(decide("npm  test", "ask", grants)).toBe("run");
    expect(decide("npm test --watch", "ask", grants)).toBe("ask");
    expect(decide("npm\ntest", "ask", grants)).toBe("ask");
    expect(decide("npm test", "plan", grants)).toBe("refuse");
  });

  it("an && chain runs only if every part is auto-run or granted", () => {
    const grants = createGrantStore();
    expect(decide("pwd && npm test", "ask", grants)).toBe("ask");
    grants.add("npm test");
    grants.add("npm run lint");
    expect(decide("pwd && npm test", "ask", grants)).toBe("run");
    expect(decide("npm test && npm run lint", "ask", grants)).toBe("run");
    expect(decide("cd src && ls", "ask", grants)).toBe("run");
    expect(decide("npm test && cd src && ls", "ask", grants)).toBe("run");
    expect(decide("pwd && npm test && npm publish", "ask", grants)).toBe("ask");
  });

  // Recheck HIGH (lead decision, §5.3): a grant was given for the folder it was asked in. After a `cd`, a
  // granted `git status` could open a planted repository whose config runs a program.
  it.each([
    "cd src && npm test",
    "cd src && pwd && npm test",
    "pushd src && npm test",
    "popd && npm test",
    "builtin cd src && npm test",
    "cd /elsewhere && npm test",
    "source env.sh && npm test",
  ])("a granted part never runs without asking after a part that changes the folder: %s", (command) => {
    const grants = createGrantStore();
    grants.add("npm test");
    for (const part of ["pushd src", "popd", "builtin cd src", "cd /elsewhere", "source env.sh"]) grants.add(part);
    expect(decide(command, "ask", grants)).toBe("ask");
    expect(decide(command, "auto-edit", grants)).toBe("ask");
  });

  it("amber, red and compound commands never run from a grant", () => {
    const grants = createGrantStore();
    for (const command of ["curl https://x", "rm -rf dist", "npm test | tail"]) {
      grants.add(command);
      expect(decide(command, "ask", grants)).toBe("ask");
    }
  });

  it("PowerShell (§12.1): an exact-string grant works for npm test; npm test; curl x is compound and never runs from a grant", () => {
    const grants = createGrantStore();
    const decidePs = (command: string): string =>
      commandDecision({ context: hostContext("ask"), command, classification: classifyCommand(command, { shell: "powershell", root: ROOT }), grants }).kind;
    expect(decidePs("npm test")).toBe("ask");
    grants.add("npm test");
    grants.add("npm test; curl x");
    expect(decidePs("npm test")).toBe("run");
    expect(decidePs("npm test; curl x")).toBe("ask");
    expect(decidePs("pwd")).toBe("ask");
  });

  it("grantFromDecision adds only a grantable command answered with allow-session", () => {
    const origin: AnswerOrigin = { provider: "kilo", model: "m" };
    const request = (command: string): PermissionRequest => ({
      kind: "command",
      command,
      cwd: "~/p",
      shell: "bash",
      timeoutSeconds: 120,
      classification: classifyCommand(command, { shell: "bash", root: ROOT }),
      requestedBy: origin,
    });
    const grants = createGrantStore();
    expect(grantFromDecision(grants, request("npm test"), { kind: "allow" })).toBe(false);
    expect(grantFromDecision(grants, request("rm -rf x"), { kind: "allow-session" })).toBe(false);
    expect(grantFromDecision(grants, request("npm test | tail"), { kind: "allow-session" })).toBe(false);
    expect(grantFromDecision(grants, request("npm test"), { kind: "allow-session" })).toBe(true);
    expect(grants.list()).toEqual(["npm test"]);
  });
});

describe("the host policy re-checks what classify.ts promises", () => {
  const base: CommandClassification = { level: "auto", compound: false, reasons: [], runsProjectCode: false, invisible: false, grantable: true, network: false, runsHiddenCommand: false, projectTask: false };
  const decideWith = (classification: CommandClassification, mode: PermissionMode = "ask"): string =>
    commandDecision({ context: hostContext(mode), command: "pwd", classification, grants: createGrantStore() }).kind;

  it("an auto classification runs only when it is neither compound nor invisible", () => {
    expect(decideWith(base)).toBe("run");
    expect(decideWith({ ...base, invisible: true })).toBe("ask");
    expect(decideWith({ ...base, compound: true })).toBe("ask");
    expect(decideWith({ ...base, invisible: true }, "plan")).toBe("refuse");
  });

  it("a granted but invisible or compound command still asks", () => {
    const grants = createGrantStore();
    grants.add("pwd");
    const other: CommandClassification = { ...base, level: "other" };
    for (const classification of [{ ...other, invisible: true }, { ...other, compound: true }]) {
      expect(commandDecision({ context: hostContext("ask"), command: "pwd", classification, grants }).kind).toBe("ask");
    }
  });
});

describe("Full on the host is a conjunction: the closed grammar AND a classifier that raises nothing", () => {
  const known: CommandClassification = {
    level: "other", compound: false, reasons: [], runsProjectCode: false, invisible: false, grantable: true, network: false,
    runsHiddenCommand: false, projectTask: false, knownLocal: true, fullGrammar: true,
  };
  const full = (classification: CommandClassification): string =>
    commandDecision({ context: hostContext("full"), command: "ls -la src", classification, grants: createGrantStore() }).kind;

  it("runs only when both halves hold", () => {
    expect(full(known)).toBe("run");
  });

  it.each([
    ["the grammar rejects it", { fullGrammar: false }],
    ["the grammar was not consulted", { fullGrammar: undefined }],
    ["the old list does not know it", { knownLocal: false }],
    ["it hides code", { runsHiddenCommand: true }],
    ["it reaches the network", { network: true }],
    ["it is red", { level: "red" as const }],
    ["it has invisible characters", { invisible: true }],
  ])("asks when %s", (_why, change) => {
    expect(full({ ...known, ...change })).toBe("ask");
  });
});
