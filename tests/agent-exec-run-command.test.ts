import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { afterAll, describe, expect, it } from "vitest";
import { createHostExecutor } from "../src/agent/exec/host-executor.js";
import { createSecretSet } from "../src/agent/fs/secret-set.js";
import { createGrantStore } from "../src/agent/permissions/grants.js";
import { PLAN_MODE_COMMAND_REFUSAL, SANDBOX_LOST_REFUSAL, createSandboxCommandAutoApproval, grantFromDecision } from "../src/agent/permissions/policy.js";
import { RUN_COMMAND_OMITTED, createRunCommandTool, formatCommandOutput, type RunCommandArgs } from "../src/agent/tools/run-command.js";
import type { ExecOutcome, ExecRequest, ExecResult, HostExecutor } from "../src/agent/sandbox/types.js";
import type { AnswerOrigin, HostToolContext, PermissionMode, PermissionRequest, Redactor, SandboxToolContext, Tool } from "../src/agent/types.js";
import { fakeSandboxExecutor, isMintedExecutor, isMintedLease, type FakeSandboxOptions } from "./helpers/fake-sandbox-executor.js";
import { createFullModeProject } from "./helpers/full-mode-project.js";
import { createTempProject } from "./helpers/temp-project.js";

const SECRET = "project-secret-value-42";
const redactor: Redactor = {
  redact: (text) => text,
  redactCommandOutput: (text) => text.split(SECRET).join("[redacted]"),
  longestSecret: SECRET.length,
};
const origin: AnswerOrigin = { provider: "kilo", model: "m" };
const ROOT = "/fake-host-root";

function result(overrides: Partial<ExecResult> = {}): ExecResult {
  return { exitCode: 0, timedOut: false, interrupted: false, output: "", droppedBytes: 0, ms: 1_234, ...overrides };
}

function fakeHost(outcome: (request: ExecRequest) => ExecOutcome): { executor: HostExecutor; requests: ExecRequest[] } {
  const requests: ExecRequest[] = [];
  const executor: HostExecutor = {
    kind: "host",
    root: ROOT,
    shellLabel: "bash",
    run: async (request) => {
      requests.push(request);
      return outcome(request);
    },
  };
  return { executor, requests };
}

function hostContext(executor: HostExecutor, mode: PermissionMode = "ask", extra: Partial<HostToolContext> = {}): HostToolContext {
  return { root: executor.root, signal: new AbortController().signal, mode, outBudgetChars: 8_000, redactor, executor, ...extra };
}

function sandboxContext(options: FakeSandboxOptions = {}, mode: PermissionMode = "ask") {
  const sandbox = fakeSandboxExecutor(options);
  const context: SandboxToolContext = {
    root: sandbox.executor.root,
    signal: new AbortController().signal,
    mode,
    outBudgetChars: 8_000,
    redactor,
    executor: sandbox.executor,
  };
  return { sandbox, context };
}

const tool = (): Tool<RunCommandArgs> =>
  createRunCommandTool({
    grants: createGrantStore(),
    shell: { kind: "bash", label: "bash" },
    autoApproval: createSandboxCommandAutoApproval({ isMintedExecutor, isMintedLease }),
  });

function parsed(raw: unknown): RunCommandArgs {
  const out = tool().parse(raw);
  if (!out.ok) throw new Error(out.error);
  return out.args;
}

describe("run_command schema and parsing (§4.1, §4.2)", () => {
  it("sends the §4.1 schema with the shell name", () => {
    const def = createRunCommandTool({ grants: createGrantStore(), shell: { kind: "pwsh", label: "PowerShell 7" } }).def;
    expect(def.function.name).toBe("run_command");
    expect(def.function.description).toContain("shell: PowerShell 7");
    expect(def.function.description).not.toContain("{SHELL_NAME}");
    expect(def.function.parameters).toMatchObject({ type: "object", required: ["command"] });
    expect(tool().kind).toBe("command");
  });

  it.each([
    [{ command: "ls" }, { command: "ls" }],
    ['{"command":"ls"}', { command: "ls" }],
    [JSON.stringify(JSON.stringify({ command: "ls" })), { command: "ls" }],
    [{ cmd: "ls" }, { command: "ls" }],
    [{ commandLine: "ls" }, { command: "ls" }],
    [{ command: "ls", timeout_seconds: "30", why: null }, { command: "ls", timeout_seconds: 30 }],
    [{ command: "ls", why: "check" }, { command: "ls", why: "check" }],
  ])("accepts %j", (raw, expected) => {
    expect(parsed(raw)).toEqual(expected);
  });

  it.each(["", "{}", '{"command":"ls"', { command: "" }, { command: "   " }, { command: 3 }, { command: "ls", timeout_seconds: "soon" }, [1]])(
    "rejects %j with the §4.2 message",
    (raw) => {
      const out = tool().parse(raw);
      expect(out.ok).toBe(false);
      if (!out.ok) expect(out.error).toMatch(/^Invalid arguments for run_command: .+ Expected: .+ Example: /);
    },
  );
});

describe("run_command prepare: the policy decides", () => {
  it("an auto-run command needs no prompt", async () => {
    const { executor } = fakeHost(() => ({ kind: "ran", result: result() }));
    const prepared = await tool().prepare({ command: "pwd" }, hostContext(executor), origin);
    expect(prepared.permission).toBeUndefined();
    expect(prepared.refusal).toBeUndefined();
  });

  it("another command builds the §7.4 prompt", async () => {
    const { executor } = fakeHost(() => ({ kind: "ran", result: result() }));
    const prepared = await tool().prepare({ command: "npm test", timeout_seconds: 9_999, why: "run the tests" }, hostContext(executor), origin);
    expect(prepared.permission).toMatchObject({
      kind: "command",
      command: "npm test",
      shell: "bash",
      timeoutSeconds: 600,
      why: "run the tests",
      requestedBy: origin,
      classification: { level: "other", runsProjectCode: true, grantable: true },
    });
  });

  it("plan mode refuses with a message for the model", async () => {
    const { executor } = fakeHost(() => ({ kind: "ran", result: result() }));
    const prepared = await tool().prepare({ command: "npm test" }, hostContext(executor, "plan"), origin);
    expect(prepared.refusal).toBe(PLAN_MODE_COMMAND_REFUSAL);
  });

  it("a sandbox session with grade auto needs no prompt; a lost lease refuses", async () => {
    const { sandbox, context } = sandboxContext();
    expect((await tool().prepare({ command: "rm -rf dist" }, context, origin)).permission).toBeUndefined();
    sandbox.loseLease("docker-error");
    expect((await tool().prepare({ command: "rm -rf dist" }, context, origin)).refusal).toBe(SANDBOX_LOST_REFUSAL);
  });

  it("an attended sandbox asks and shows the real project folder", async () => {
    const { context } = sandboxContext({ tier: "container-shared-vm", projectRoot: "/fake-project" });
    const prepared = await tool().prepare({ command: "npm test" }, context, origin);
    expect(prepared.permission).toMatchObject({ kind: "command", cwd: "/fake-project", shell: "/bin/bash (copia aislada)" });
  });
});

describe("run_command execute: only through context.executor.run()", () => {
  it("runs in the sandbox through the session executor, never on the host", async () => {
    const { sandbox, context } = sandboxContext({
      outcome: () => ({ kind: "ran", result: result({ output: `ok ${SECRET}\n` }) }),
    });
    const out = await tool().execute({ command: "npm test", timeout_seconds: 30 }, context);
    expect(sandbox.runs()).toHaveLength(1);
    expect(sandbox.runs()[0]).toMatchObject({ command: "npm test", cwd: context.root, timeoutMs: 30_000 });
    expect(out.ok).toBe(true);
    expect(out.content).toContain("ok [redacted]");
    expect(out.content).not.toContain(SECRET);
  });

  it("runs on the host through HostExecutor (spy runner)", async () => {
    const project = await createTempProject();
    try {
      const calls: string[] = [];
      const executor = await createHostExecutor({
        root: project.root,
        providerEnvNames: [],
        secretValues: [],
        runner: async (request) => {
          calls.push(request.command);
          return result({ output: "done\n" });
        },
      });
      const out = await tool().execute({ command: "echo done" }, hostContext(executor));
      expect(calls).toEqual(["echo done"]);
      expect(out.content).toContain("done");
    } finally {
      await project.cleanup();
    }
  });

  it("formats exit code and time, strips ANSI, collapses \\r progress and redacts", async () => {
    const output = `\x1b[31mred\x1b[0m\n10%\r50%\r100%\nkey=${SECRET}\r\n`;
    const { executor } = fakeHost(() => ({ kind: "ran", result: result({ exitCode: 2, output }) }));
    const out = await tool().execute({ command: "x" }, hostContext(executor));
    expect(out.ok).toBe(false);
    expect(out.content).toBe("exit 2 · 1.2 s\nred\n100%\nkey=[redacted]\n");
    expect(out.summary).toEqual({ es: "salida 2 · 1,2 s", en: "exit 2 · 1.2 s" });
    expect(out.fullOutput).toBe("red\n100%\nkey=[redacted]\n");
  });

  it("re-checks the .env files before redacting the final output (the command may have just written one)", async () => {
    const calls: string[] = [];
    const late: Redactor = {
      redact: (text) => text,
      redactCommandOutput: (text) => { calls.push("redact"); return calls.includes("refresh") ? text.split(SECRET).join("[redacted]") : text; },
      longestSecret: SECRET.length,
      refresh: () => { calls.push("refresh"); },
    };
    const { executor } = fakeHost(() => ({ kind: "ran", result: result({ output: `API_KEY=${SECRET}\n` }) }));
    const out = await tool().execute({ command: "x" }, hostContext(executor, "ask", { redactor: late }));
    expect(calls[0]).toBe("refresh");
    expect(out.content).toContain("API_KEY=[redacted]");
    expect(out.fullOutput).not.toContain(SECRET);
  });

  it("with the real secret set, a .env the command writes in a new folder is redacted at once (inside the throttle window)", async () => {
    const project = await createTempProject();
    try {
      let t = 0;
      const set = createSecretSet({ projectRoot: project.root, globalSecrets: [], now: () => t });
      t = 400;
      expect(set.redactCommandOutput("building...")).toBe("building...");
      const LATE = "Zx9-apiKey-77aa-QQ11-late-secret";
      const { executor } = fakeHost(() => {
        mkdirSync(project.path("apps/api"), { recursive: true });
        writeFileSync(project.path("apps/api/.env"), `API_KEY=${LATE}\n`);
        t = 700;
        return { kind: "ran", result: result({ output: `API_KEY=${LATE}\n` }) };
      });
      const out = await tool().execute({ command: "x" }, hostContext(executor, "ask", { redactor: set }));
      expect(out.content).toContain("API_KEY=[redacted]");
      expect(out.content).not.toContain(LATE);
      expect(out.fullOutput).not.toContain(LATE);
    } finally {
      await project.cleanup();
    }
  });

  it("keeps the first 30% and the last 70% of a long output", async () => {
    const lines = Array.from({ length: 2_000 }, (_, i) => `line ${i}`);
    const { executor } = fakeHost(() => ({ kind: "ran", result: result({ output: `${lines.join("\n")}\n` }) }));
    const out = await tool().execute({ command: "x" }, hostContext(executor, "ask", { outBudgetChars: 2_000 }));
    expect(out.content.length).toBeLessThanOrEqual(2_100);
    expect(out.content).toContain("line 0\n");
    expect(out.content).toContain("line 1999\n");
    expect(out.content).toMatch(/\[… \d+ lines omitted …\]/);
    const [head = "", tail = ""] = out.content.split(/\[… \d+ lines omitted …\]/);
    expect(tail.length).toBeGreaterThan(head.length);
    expect(out.fullOutput).toContain("line 1000");
  });

  it("reports timeouts, Esc and dropped bytes", async () => {
    const timedOut = fakeHost(() => ({ kind: "ran", result: result({ exitCode: null, timedOut: true, output: "partial\n" }) }));
    const first = await tool().execute({ command: "x", timeout_seconds: 5 }, hostContext(timedOut.executor));
    expect(first.content.split("\n")[0]).toBe("timed out after 5 s · 1.2 s");
    expect(first.summary.es).toContain("tiempo agotado");
    expect(first.ok).toBe(false);

    const stopped = fakeHost(() => ({ kind: "ran", result: result({ exitCode: null, interrupted: true }) }));
    const second = await tool().execute({ command: "x" }, hostContext(stopped.executor));
    expect(second.content).toContain("stopped by the user");
    expect(second.summary).toEqual({ es: "detenido · 1,2 s", en: "stopped · 1.2 s" });

    const dropped = fakeHost(() => ({ kind: "ran", result: result({ droppedBytes: 10, output: "x\n" }) }));
    expect((await tool().execute({ command: "x" }, hostContext(dropped.executor))).content).toContain("10 bytes of output were not kept");
  });

  it("a refused outcome tells the model nothing ran", async () => {
    const { executor } = fakeHost(() => ({ kind: "refused", failure: { kind: "folder", reason: "inside-work-root" } }));
    const out = await tool().execute({ command: "x" }, hostContext(executor));
    expect(out.ok).toBe(false);
    expect(out.content).toMatch(/nothing ran/i);
  });

  it("live output lines are redacted, private key blocks included", async () => {
    const seen: string[] = [];
    const lines = ["start", `token ${SECRET}`, "-----BEGIN OPENSSH PRIVATE KEY-----", "b3BlbnNzaC1rZXktdjEAAAAA", "-----END OPENSSH PRIVATE KEY-----", "after"];
    const { executor } = fakeHost((request) => {
      for (const line of lines) request.onOutputLine?.(line);
      return { kind: "ran", result: result() };
    });
    await tool().execute({ command: "x" }, hostContext(executor, "ask", { onOutputLine: (line) => seen.push(line) }));
    expect(seen).toEqual(["start", "token [redacted]", "[redacted]", "[redacted]", "[redacted]", "after"]);
  });

  it("a key split late by an invisible character leaves hidden whole, live and in the result (J34 review)", async () => {
    const project = await createTempProject();
    try {
      const set = createSecretSet({ projectRoot: project.root, globalSecrets: [] });
      const tail = "I9j0K1L2M3N4O5P6Q7R8";
      const line = `TOKEN=ghp_A1b2C3d4E5f6G7h8\u200B${tail}`;
      const seen: string[] = [];
      const { executor } = fakeHost((request) => {
        request.onOutputLine?.(line);
        return { kind: "ran", result: result({ output: `${line}\n` }) };
      });
      const out = await tool().execute({ command: "x" }, hostContext(executor, "ask", { redactor: set, onOutputLine: (shown) => seen.push(shown) }));
      expect(seen).toEqual(["TOKEN=[redacted]"]);
      expect(out.content).not.toContain(tail.slice(0, 10));
      expect(out.fullOutput).toBe("TOKEN=[redacted]\n");
    } finally {
      await project.cleanup();
    }
  });

  it("a private-key block whose BEGIN or END line holds an invisible character is hidden line by line (J34 review)", async () => {
    const seen: string[] = [];
    const lines = ["-----BEGIN RSA PRI\u200BVATE KEY-----", "MIIEowIBAAKCAQEAbody", "-----END RSA PRIVATE\u2060 KEY-----", "after"];
    const { executor } = fakeHost((request) => {
      for (const line of lines) request.onOutputLine?.(line);
      return { kind: "ran", result: result() };
    });
    await tool().execute({ command: "x" }, hostContext(executor, "ask", { onOutputLine: (line) => seen.push(line) }));
    expect(seen).toEqual(["[redacted]", "[redacted]", "[redacted]", "after"]);
  });

  it.each([
    ["plain", "-----END RSA PRIVATE KEY----------BEGIN RSA PRIVATE KEY-----"],
    ["with an invisible character in END", "-----END RSA PRIVATE\u200B KEY----------BEGIN RSA PRIVATE KEY-----"],
  ])("an END and the next BEGIN on one line keep the second key hidden live (%s, J34 review)", async (_label, joined) => {
    const seen: string[] = [];
    const lines = ["-----BEGIN RSA PRIVATE KEY-----", "MIIEowIBAAKCAQEAfirstbody", joined, "MIIEpAIBAAKCAQEAsecondbody", "-----END RSA PRIVATE KEY-----", "after"];
    const { executor } = fakeHost((request) => {
      for (const line of lines) request.onOutputLine?.(line);
      return { kind: "ran", result: result() };
    });
    await tool().execute({ command: "x" }, hostContext(executor, "ask", { onOutputLine: (line) => seen.push(line) }));
    expect(seen).toEqual(["[redacted]", "[redacted]", "[redacted]", "[redacted]", "[redacted]", "after"]);
  });

  it("a ghp_ run glued to a split sk- prefix leaves the result and the live line hidden (J34 review)", async () => {
    const project = await createTempProject();
    try {
      const set = createSecretSet({ projectRoot: project.root, globalSecrets: [] });
      const line = "ghp_A1b2C3d4E5f6G7h8I9j0K1L2\u200Bs\u200Bk-proj-Qw12Er34Ty56Ui78Op90As12Df34Gh56Jk78";
      const seen: string[] = [];
      const { executor } = fakeHost((request) => {
        request.onOutputLine?.(line);
        return { kind: "ran", result: result({ output: `${line}\n` }) };
      });
      const out = await tool().execute({ command: "x" }, hostContext(executor, "ask", { redactor: set, onOutputLine: (shown) => seen.push(shown) }));
      expect(seen.join("")).not.toContain("Er34Ty56");
      expect(out.content).not.toContain("Er34Ty56");
      expect(out.fullOutput).not.toContain("proj-Qw12");
    } finally {
      await project.cleanup();
    }
  });

  it.each([
    [
      "an END with an invisible character does not close a block a plain BEGIN opened",
      ["-----BEGIN RSA PRIVATE KEY-----", "MIIEowIBAAKCAQEAfirstbody", "-----E\u3164ND RSA PRIVATE KEY-----", "VTLw7onLRnrq0IzW7yWRsecondbody", "-----END RSA PRIVATE KEY-----", "after"],
      ["[redacted]", "[redacted]", "[redacted]", "[redacted]", "[redacted]", "after"],
    ],
    [
      "a plain BEGIN inside a block a split BEGIN opened needs a plain END",
      ["-----BEGIN RSA PRI\u200BVATE KEY-----", "-----BEGIN RSA PRIVATE KEY-----", "MIIEowIBAAKCAQEAbody", "-----END RSA PRIVATE\u200B KEY-----", "MIIEpAIBAAKCAQEAsecond", "-----END RSA PRIVATE KEY-----", "after"],
      ["[redacted]", "[redacted]", "[redacted]", "[redacted]", "[redacted]", "[redacted]", "after"],
    ],
  ])("%s (J34 review 3)", async (_label, lines, expected) => {
    const seen: string[] = [];
    const { executor } = fakeHost((request) => {
      for (const line of lines) request.onOutputLine?.(line);
      return { kind: "ran", result: result() };
    });
    await tool().execute({ command: "x" }, hostContext(executor, "ask", { onOutputLine: (line) => seen.push(line) }));
    expect(seen).toEqual(expected);
  });

  it.each([
    [
      "a split BEGIN glued before a plain BEGIN does not hide it",
      ["-----BEGIN RSA PRIVATE KEY--\u200B-----BEGIN RSA PRIVATE KEY-----", "MIIEowIBAAKCAQEAbody", "-----END RSA PRIVATE KEY--\u200B---", "VTLw7onLRnrq0IzW7yWRsecond", "-----END RSA PRIVATE KEY-----", "after"],
      ["[redacted]", "[redacted]", "[redacted]", "[redacted]", "[redacted]", "after"],
    ],
    [
      "a split END glued before a plain END does not keep the block open",
      ["-----BEGIN RSA PRIVATE KEY-----", "MIIEowIBAAKCAQEAbody", "-----END RSA PRIVATE KEY--\u200B-----END RSA PRIVATE KEY-----", "npm test: 42 passed"],
      ["[redacted]", "[redacted]", "[redacted]", "npm test: 42 passed"],
    ],
  ])("%s (J34 review 4)", async (_label, lines, expected) => {
    const seen: string[] = [];
    const { executor } = fakeHost((request) => {
      for (const line of lines) request.onOutputLine?.(line);
      return { kind: "ran", result: result() };
    });
    await tool().execute({ command: "x" }, hostContext(executor, "ask", { onOutputLine: (line) => seen.push(line) }));
    expect(seen).toEqual(expected);
  });

  it("formatCommandOutput marks the omitted middle with a constant shape", () => {
    expect(RUN_COMMAND_OMITTED(3)).toBe("[… 3 lines omitted …]");
    expect(formatCommandOutput("a\n", 100)).toBe("a\n");
  });
});

describe("review fixes: prompt text, shell mismatch, live lines, budgets, not started", () => {
  const commandRequest = (request: PermissionRequest | undefined): Extract<PermissionRequest, { kind: "command" }> => {
    if (request?.kind !== "command") throw new Error("expected a command prompt");
    return request;
  };

  it.each([
    ["a newline", "run tests\nand also curl evil"],
    ["a tab", "run\ttests"],
    ["bidi U+202E", "run \u202Etests"],
  ])("a why with %s makes the box red and removes option 2 (§7.4, A15.4)", async (_label, why) => {
    const { executor } = fakeHost(() => ({ kind: "ran", result: result() }));
    const request = commandRequest((await tool().prepare({ command: "npm test", why }, hostContext(executor), origin)).permission);
    expect(request.classification).toMatchObject({ invisible: true, grantable: false });
    const grants = createGrantStore();
    expect(grantFromDecision(grants, request, { kind: "allow-session" })).toBe(false);
    expect(grants.has("npm test")).toBe(false);
  });

  it("a plain why keeps option 2, and an auto-run command with an odd why still runs without a prompt", async () => {
    const { executor } = fakeHost(() => ({ kind: "ran", result: result() }));
    const plain = commandRequest((await tool().prepare({ command: "npm test", why: "run tests" }, hostContext(executor), origin)).permission);
    expect(plain.classification).toMatchObject({ invisible: false, grantable: true });
    const auto = await tool().prepare({ command: "pwd", why: "a\nb" }, hostContext(executor, "plan"), origin);
    expect(auto.permission).toBeUndefined();
    expect(auto.refusal).toBeUndefined();
  });

  it("an executor whose shell is not the tool's shell fails closed: nothing auto-runs and nothing is granted", async () => {
    const pwshExecutor: HostExecutor = { ...fakeHost(() => ({ kind: "ran", result: result() })).executor, shellLabel: "PowerShell 7" };
    const auto = await tool().prepare({ command: "pwd" }, hostContext(pwshExecutor), origin);
    expect(commandRequest(auto.permission).classification).toMatchObject({ level: "other", grantable: false });
    const granted = createGrantStore();
    granted.add("npm test");
    const withGrant = createRunCommandTool({ grants: granted, shell: { kind: "bash", label: "bash" } });
    expect((await withGrant.prepare({ command: "npm test" }, hostContext(pwshExecutor), origin)).permission).toBeDefined();
    const { executor: bashExecutor } = fakeHost(() => ({ kind: "ran", result: result() }));
    expect((await withGrant.prepare({ command: "npm test" }, hostContext(bashExecutor), origin)).permission).toBeUndefined();
  });

  it("under a shell mismatch an && chain of auto and granted parts still asks", async () => {
    const pwshExecutor: HostExecutor = { ...fakeHost(() => ({ kind: "ran", result: result() })).executor, shellLabel: "PowerShell 7" };
    const grants = createGrantStore();
    grants.add("npm test");
    const withGrant = createRunCommandTool({ grants, shell: { kind: "bash", label: "bash" } });
    expect((await withGrant.prepare({ command: "cd src && npm test" }, hostContext(pwshExecutor), origin)).permission).toBeDefined();
  });

  it("a displayed folder with invisible characters makes the box red and removes option 2", async () => {
    const { context } = sandboxContext({ tier: "container-shared-vm", projectRoot: "/fake-pro\u202Eject" });
    const request = commandRequest((await tool().prepare({ command: "npm test" }, context, origin)).permission);
    expect(request.classification).toMatchObject({ invisible: true, grantable: false });
  });

  it("live lines strip terminal codes before redacting, so a secret split by SGR never reaches the screen", async () => {
    const seen: string[] = [];
    const split = `key=${SECRET.slice(0, 10)}\x1b[0m${SECRET.slice(10)}`;
    const keyLine = "\x1b[1m-----BEGIN RSA PRIVATE KEY-----";
    const { executor } = fakeHost((request) => {
      for (const line of [split, keyLine, "abc", "-----END RSA PRIVATE KEY-----", "\x1b[32mok\x1b[0m"]) request.onOutputLine?.(line);
      return { kind: "ran", result: result() };
    });
    await tool().execute({ command: "x" }, hostContext(executor, "ask", { onOutputLine: (line) => seen.push(line) }));
    expect(seen).toEqual(["key=[redacted]", "[redacted]", "[redacted]", "[redacted]", "ok"]);
  });

  it("formatCommandOutput never exceeds a tiny budget with one long line", () => {
    const text = "x".repeat(1_000);
    for (const budget of [0, 10, 40, 57, 100]) expect(formatCommandOutput(text, budget).length).toBeLessThan(120);
  });

  it("a command that never started is reported as such, not as killed", async () => {
    const project = await createTempProject();
    try {
      const executor = await createHostExecutor({ root: project.root, providerEnvNames: [], secretValues: [], runner: () => Promise.reject(new Error("never")) });
      const out = await tool().execute({ command: "ls" }, { ...hostContext(executor), root: project.path("missing") });
      expect(out.content.split("\n")[0]).toBe("did not start");
      expect(out.summary).toEqual({ es: "no se inició", en: "did not start" });
      expect(out.ok).toBe(false);
    } finally {
      await project.cleanup();
    }
  });

  it.skipIf(process.platform === "win32")("a command that prints the not-started text and is then killed is reported as killed (recheck low)", async () => {
    const project = await createTempProject();
    try {
      const executor = await createHostExecutor({ root: project.root, providerEnvNames: [], secretValues: [] });
      const command = "printf 'Could not start the command: nothing ran'; touch did-run.txt; kill -9 $$";
      const out = await tool().execute({ command }, hostContext(executor));
      expect(existsSync(project.path("did-run.txt"))).toBe(true);
      expect(out.content.split("\n")[0]).toMatch(/^killed · /);
      expect(out.summary.en).toMatch(/^killed/);
    } finally {
      await project.cleanup();
    }
  });

  it("a fake executor's result that merely starts with the not-started text is not reported as not started", async () => {
    const { executor } = fakeHost(() => ({ kind: "ran", result: result({ exitCode: null, output: "Could not start the command: x" }) }));
    const out = await tool().execute({ command: "x" }, hostContext(executor));
    expect(out.content.split("\n")[0]).toMatch(/^killed · /);
  });
});

describe("Full on the host in a real project: a shell the grammar can't read asks", () => {
  const project = createFullModeProject();
  afterAll(() => project.cleanup());
  const inProject = (shellLabel: string): HostExecutor => ({ ...fakeHost(() => ({ kind: "ran", result: result() })).executor, root: project.root, shellLabel });
  const powershellTool = (): Tool<RunCommandArgs> =>
    createRunCommandTool({ grants: createGrantStore(), shell: { kind: "powershell", label: "PowerShell 7" } });

  it.each(["npm test", "ls src"])("with a bash executor, %s runs unasked (the control)", async (command) => {
    const prepared = await tool().prepare({ command }, hostContext(inProject("bash"), "full"), origin);
    expect(prepared.permission).toBeUndefined();
    expect(prepared.refusal).toBeUndefined();
  });

  it("git asks in Full (polish F1-F3): with a bash executor, git status asks", async () => {
    const request = commandRequest((await tool().prepare({ command: "git status" }, hostContext(inProject("bash"), "full"), origin)).permission);
    expect(request.classification.fullGrammar).toBe(false);
  });

  it.each(["npm test", "git status"])("under a shell mismatch, Full asks for %s", async (command) => {
    const request = commandRequest((await tool().prepare({ command }, hostContext(inProject("PowerShell 7"), "full"), origin)).permission);
    expect(request.classification).toMatchObject({ knownLocal: false, fullGrammar: false, grantable: false });
  });

  it.each(["npm test", "git status", "Get-ChildItem", "ls src"])("in PowerShell, Full asks for %s", async (command) => {
    const request = commandRequest((await powershellTool().prepare({ command }, hostContext(inProject("PowerShell 7"), "full"), origin)).permission);
    expect(request.classification.fullGrammar).not.toBe(true);
  });
});

describe("Full on the host: only a shell the grammar models runs anything unasked (review C-BYP-1)", () => {
  const project = createFullModeProject();
  afterAll(() => project.cleanup());
  const executor: HostExecutor = { ...fakeHost(() => ({ kind: "ran", result: result() })).executor, root: project.root, shellLabel: "sh" };
  const shellTool = (shell: { readonly kind: "sh" | "bash"; readonly path?: string }): Tool<RunCommandArgs> =>
    createRunCommandTool({ grants: createGrantStore(), shell: { ...shell, label: "sh" } });
  const COMMANDS = ["npm test", "git status", "cat src/a.ts", "cp src/a.ts =mytool", "rm =tool2", "mv =tool3 src/", "touch =node", "cat =ssh", "touch notes.md"];

  it.each(["/bin/zsh", "/usr/local/bin/fish", "/opt/homebrew/bin/nu", "/usr/local/bin/mypwsh"])("an override to %s (kind sh) asks for everything Full would run", async (file) => {
    for (const command of COMMANDS) {
      const prepared = await shellTool({ kind: "sh", path: file }).prepare({ command }, hostContext(executor, "full"), origin);
      expect(commandRequest(prepared.permission).classification.fullGrammar).toBe(false);
    }
  });

  // Review round 3, F5: what the four Full texts say. zsh or fish still run the look-ups every mode runs
  // (the auto-run list); PowerShell asks for those too; /bin/sh is read like bash.
  it.each(["/bin/zsh", "/usr/local/bin/fish"])("under %s, only the look-ups every mode runs go unasked", async (file) => {
    const zsh = shellTool({ kind: "sh", path: file });
    for (const command of ["ls", "pwd", "ls -la src"]) {
      expect((await zsh.prepare({ command }, hostContext(executor, "full"), origin)).permission).toBeUndefined();
      expect((await zsh.prepare({ command }, hostContext(executor, "ask"), origin)).permission).toBeUndefined();
    }
    for (const command of ["git status", "cat src/a.ts", "npm test", "touch notes.md"]) {
      expect((await zsh.prepare({ command }, hostContext(executor, "full"), origin)).permission?.kind).toBe("command");
    }
  });

  it("in PowerShell even the look-ups ask in Full", async () => {
    const pwsh = createRunCommandTool({ grants: createGrantStore(), shell: { kind: "pwsh", label: "PowerShell 7" } });
    for (const command of ["ls", "pwd", "git status"]) {
      expect((await pwsh.prepare({ command }, hostContext({ ...executor, shellLabel: "PowerShell 7" }, "full"), origin)).permission?.kind).toBe("command");
    }
  });

  it("an sh-kind shell with no known path asks too", async () => {
    const prepared = await shellTool({ kind: "sh" }).prepare({ command: "npm test" }, hostContext(executor, "full"), origin);
    expect(commandRequest(prepared.permission).classification.fullGrammar).toBe(false);
  });

  it("/bin/sh is read like bash: the controls run, a leading = still asks", async () => {
    const sh = shellTool({ kind: "sh", path: "/bin/sh" });
    for (const command of ["npm test", "cat src/a.ts"]) {
      expect((await sh.prepare({ command }, hostContext(executor, "full"), origin)).permission).toBeUndefined();
    }
    // Full asks for every git command (polish review F1-F3, 2026-12-07).
    for (const command of ["git status", "cp src/a.ts =mytool", "touch =node", "cat =ssh"]) {
      expect(commandRequest((await sh.prepare({ command }, hostContext(executor, "full"), origin)).permission).classification.fullGrammar).toBe(false);
    }
  });

  it("outside Full the grammar is not computed at all", async () => {
    const bashTool = shellTool({ kind: "bash" });
    const prepared = await bashTool.prepare({ command: "cat src/a.ts" }, hostContext({ ...executor, shellLabel: "sh" }, "ask"), origin);
    expect(commandRequest(prepared.permission).classification.fullGrammar).toBe(false);
  });
});

function commandRequest(request: PermissionRequest | undefined): Extract<PermissionRequest, { kind: "command" }> {
  if (request?.kind !== "command") throw new Error("expected a command prompt");
  return request;
}
