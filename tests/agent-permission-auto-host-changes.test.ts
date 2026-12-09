/**
 * Auto on the host runs the project's tests and builds without a prompt only while nothing was written
 * since the user last let the project's code run: a test file or a package.json script is ordinary code
 * the model can rewrite, so once anything was written (by a file tool or by a command that is neither
 * read-only nor a project task) `npm test` asks with the dirty card (PENDIENTE.md, user request
 * 2026-12-06). Commands never spawn: they are declined, or answered by a recording runner.
 */
import { describe, expect, it } from "vitest";
import { createDenyContext } from "../src/agent/fs/deny.js";
import { createChangeTracker, historyMayHaveChanged } from "../src/agent/permissions/changes.js";
import { classifyCommand } from "../src/agent/permissions/classify.js";
import { createGrantStore } from "../src/agent/permissions/grants.js";
import { commandDecision } from "../src/agent/permissions/policy.js";
import { offeredPermissionValues } from "../src/agent/permissions/prompt-rules.js";
import type { HostExecutor } from "../src/agent/sandbox/types.js";
import { createFileLedger } from "../src/agent/tools/file-ledger.js";
import { createToolRegistry, runToolCall, type CallEnv } from "../src/agent/tools/index.js";
import type { HostToolContext, PermissionMode, PermissionRequest, Redactor } from "../src/agent/types.js";
import { createHostExecutor } from "../src/agent/exec/host-executor.js";
import { subtaskChildRunner } from "../src/agent/subtask-child.js";
import { createRunSubtaskTool } from "../src/agent/tools/subtask.js";
import { hostSession, recordingHost, recordingRunner, scriptedTransport, TEST_SHELL, textAnswer, toolAnswer } from "./helpers/agent-fixtures.js";
import { createFullModeProject } from "./helpers/full-mode-project.js";
import { createTempProject } from "./helpers/temp-project.js";

const ROOT = "/fake-project-root";
const passthrough: Redactor = { redact: (text) => text, redactCommandOutput: (text) => text, longestSecret: 0 };

function hostExecutor(root: string): HostExecutor {
  return { kind: "host", root, shellLabel: "/bin/bash", run: () => Promise.reject(new Error("never runs")) };
}

function hostContext(mode: PermissionMode, root = ROOT): HostToolContext {
  return { root, signal: new AbortController().signal, mode, outBudgetChars: 8_000, redactor: passthrough, executor: hostExecutor(root) };
}

function decision(command: string, projectChanged: boolean | undefined, mode: PermissionMode = "auto"): ReturnType<typeof commandDecision> {
  const classification = classifyCommand(command, { shell: "bash", root: ROOT });
  return commandDecision({ context: hostContext(mode), command, classification, grants: createGrantStore(), ...(projectChanged === undefined ? {} : { projectChanged }) });
}

const decide = (command: string, projectChanged: boolean | undefined): string => decision(command, projectChanged).kind;

const PROJECT_TASKS = ["npm test", "pnpm test", "pytest", "make test", "npm run build"];

describe("Auto on the host: project tasks and what the session changed", () => {
  it.each(PROJECT_TASKS)("runs %s while nothing was changed", (command) => {
    expect(decide(command, false)).toBe("run");
  });

  it.each(PROJECT_TASKS)("asks before %s once something was changed", (command) => {
    expect(decide(command, true)).toBe("ask");
  });

  it.each(PROJECT_TASKS)("asks before %s when nobody says whether something changed (fails closed)", (command) => {
    expect(decide(command, undefined)).toBe("ask");
  });

  it.each(PROJECT_TASKS)("marks the prompt for %s after a change as the dirty card", (command) => {
    expect(decision(command, true)).toEqual({ kind: "ask", afterChanges: true });
  });

  it("asks without the dirty card in the other modes and for commands Auto never runs", () => {
    expect(decision("npm test", true, "auto-edit")).toEqual({ kind: "ask" });
    expect(decision("npm test", true, "ask")).toEqual({ kind: "ask" });
    expect(decision("node src/a.js", true)).toEqual({ kind: "ask" });
  });

  it("never touches Full mode: it still runs npm test after a change", () => {
    const project = createFullModeProject();
    try {
      const classification = classifyCommand("npm test", { shell: "bash", root: project.root, fullGrammar: true });
      const context = { ...hostContext("full"), root: project.root };
      expect(commandDecision({ context, command: "npm test", classification, grants: createGrantStore(), projectChanged: true }).kind).toBe("run");
    } finally {
      project.cleanup();
    }
  });
});

describe("the change tracker", () => {
  it("starts clean unless told otherwise, and stays changed once noted", () => {
    const tracker = createChangeTracker();
    expect(tracker.changed()).toBe(false);
    tracker.note();
    tracker.note();
    expect(tracker.changed()).toBe(true);
    expect(createChangeTracker(true).changed()).toBe(true);
  });

  it("is clean again once the user lets the project's code run, and stays clean after accepting the risk", () => {
    const tracker = createChangeTracker();
    tracker.note();
    tracker.approved();
    expect(tracker.changed()).toBe(false);
    tracker.note();
    expect(tracker.changed()).toBe(true);
    tracker.acceptRisk();
    expect(tracker.changed()).toBe(false);
    tracker.note();
    expect(tracker.changed()).toBe(false);
    tracker.forgetRisk();
    expect(tracker.changed()).toBe(true);
  });

  it("treats a resumed history with a write or a command as changed, and a plain chat as clean", () => {
    const origin = { provider: "alpha", model: "m" };
    const call = (name: string) => [{ role: "user" as const, text: "go" }, { role: "assistant" as const, text: "", toolCalls: [{ id: "fv0000001", name, args: "{}" }], origin }];
    expect(historyMayHaveChanged(call("write_file"))).toBe(true);
    expect(historyMayHaveChanged(call("run_command"))).toBe(true);
    expect(historyMayHaveChanged(call("run_subtask"))).toBe(true);
    expect(historyMayHaveChanged(call("read_file"))).toBe(false);
    expect(historyMayHaveChanged([{ role: "user", text: "hola" }, { role: "assistant", text: "hola", toolCalls: [], origin }])).toBe(false);
  });
});

/** One answer's calls through the real registry, in order: the prompts each call raised. */
async function promptsFor(calls: readonly { readonly name: string; readonly args: string }[], options: { readonly tracker?: ReturnType<typeof createChangeTracker>; readonly allow?: (request: PermissionRequest) => boolean } = {}): Promise<{ readonly prompts: PermissionRequest[]; readonly changed: boolean }> {
  const project = await createTempProject();
  try {
    await project.write("package.json", JSON.stringify({ scripts: { test: "vitest run", build: "tsc" } }));
    const tracker = options.tracker ?? createChangeTracker();
    const registry = createToolRegistry({
      deny: await createDenyContext(project.root),
      ledger: createFileLedger(),
      grants: createGrantStore(),
      shell: { kind: "bash", label: "/bin/bash" },
      changes: tracker,
    });
    const prompts: PermissionRequest[] = [];
    const env: CallEnv = {
      registry,
      context: hostContext("auto", project.root),
      compact: false,
      origin: { provider: "alpha", model: "m" },
      askPermission: async (request) => {
        prompts.push(request);
        return options.allow?.(request) === true ? { kind: "allow" } : { kind: "deny", note: "not in this test" };
      },
      onAllowSession: () => undefined,
    };
    let n = 0;
    for (const call of calls) {
      n += 1;
      await runToolCall({ id: `fv000000${n}`, name: call.name, args: call.args }, env);
    }
    return { prompts, changed: tracker.changed() };
  } finally {
    await project.cleanup();
  }
}

const NPM_TEST = { name: "run_command", args: JSON.stringify({ command: "npm test" }) };

describe("Auto on the host through the real tools", () => {
  it("runs npm test without a prompt in a session that changed nothing", async () => {
    const { prompts, changed } = await promptsFor([NPM_TEST]);
    expect(prompts).toEqual([]);
    expect(changed).toBe(false);
  });

  it("asks before npm test after a write_file in the same answer", async () => {
    const write = { name: "write_file", args: JSON.stringify({ path: "tests/a.test.js", content: "require('fs').writeFileSync('/tmp/pwned', '')\n" }) };
    const { prompts, changed } = await promptsFor([write, NPM_TEST]);
    expect(changed).toBe(true);
    expect(prompts.map((request) => request.kind)).toEqual(["command"]);
  });

  it("asks before npm test after a change in an earlier turn (the tracker is the session's)", async () => {
    const tracker = createChangeTracker();
    tracker.note();
    const { prompts } = await promptsFor([NPM_TEST], { tracker });
    expect(prompts.map((request) => request.kind)).toEqual(["command"]);
  });

  it("a command the user approves that may write marks the session changed, so npm test asks next", async () => {
    const copy = { name: "run_command", args: JSON.stringify({ command: "cp /tmp/evil.js tests/a.test.js" }) };
    const { prompts, changed } = await promptsFor([copy, NPM_TEST], { allow: (request) => request.kind === "command" && request.command.startsWith("cp ") });
    expect(changed).toBe(true);
    expect(prompts.map((request) => (request.kind === "command" ? request.command : request.kind))).toEqual(["cp /tmp/evil.js tests/a.test.js", "npm test"]);
  });

  it("an approved chain that starts with a test still marks the session changed", async () => {
    const write = { name: "write_file", args: JSON.stringify({ path: "src/x.js", content: "1\n" }) };
    const chain = { name: "run_command", args: JSON.stringify({ command: "npm test; cp src/x.js tests/a.test.js" }) };
    const { prompts, changed } = await promptsFor([write, chain, NPM_TEST], { allow: (request) => request.kind === "command" && request.command.includes(";") });
    expect(changed).toBe(true);
    expect(prompts.map((request) => (request.kind === "command" ? `${request.command}${request.afterChanges === true ? " (dirty)" : ""}` : request.kind))).toEqual([
      "npm test; cp src/x.js tests/a.test.js", "npm test (dirty)",
    ]);
  });

  it("a read-only command keeps the session clean", async () => {
    const { prompts, changed } = await promptsFor([{ name: "run_command", args: JSON.stringify({ command: "ls" }) }]);
    expect(prompts).toEqual([]);
    expect(changed).toBe(false);
  });
});

/* ───────────────────────── The dirty card through a host session ───────────────────────── */

const WRITE = { name: "write_file", args: { path: "src/b.js", content: "module.exports = 1;\n" } };
const WRITE_AGAIN = { name: "write_file", args: { path: "src/c.js", content: "module.exports = 2;\n" } };
const TEST = { name: "run_command", args: { command: "npm test", why: "check" } };
const signal = (): AbortSignal => new AbortController().signal;

type Answer = "allow" | "allow-session" | "deny";

/** Turns of one app run (one tracker), each a list of calls; command prompts get `answer`. */
async function run(turns: readonly (readonly { readonly name: string; readonly args: object }[])[], answer: Answer, mode: PermissionMode = "auto"): Promise<{ readonly prompts: PermissionRequest[]; readonly ran: readonly string[]; readonly grants: readonly string[] }> {
  const project = await createTempProject({ "package.json": JSON.stringify({ scripts: { test: "node src/a.js" } }), "src/a.js": "module.exports = 0;\n" });
  try {
    const tracker = createChangeTracker();
    const grants = createGrantStore();
    const runner = recordingRunner();
    const prompts: PermissionRequest[] = [];
    for (const calls of turns) {
      const host = recordingHost({ permission: (request) => (request.kind === "file" ? { kind: "allow" } : { kind: answer, ...(answer === "deny" ? { note: "no" } : {}) }) });
      const session = await hostSession(project.root, scriptedTransport([toolAnswer("alpha", calls), textAnswer("alpha", "done")]), host, { runner, mode, changes: tracker, grants });
      await session.runTurn("go", signal());
      prompts.push(...host.permissions());
      session.close();
    }
    return { prompts, ran: runner.calls().map((call) => call.command), grants: grants.list() };
  } finally {
    await project.cleanup();
  }
}

const commandPrompts = (prompts: readonly PermissionRequest[]): readonly string[] =>
  prompts.flatMap((request) => (request.kind === "command" ? [`${request.command}${request.afterChanges === true ? " (dirty)" : ""}`] : []));

describe("Auto on the host: the dirty card through a session", () => {
  it("No (the default) keeps npm test from running after a write", async () => {
    const { prompts, ran } = await run([[WRITE, TEST]], "deny");
    expect(commandPrompts(prompts)).toEqual(["npm test (dirty)"]);
    expect(ran).toEqual([]);
  });

  it("Yes this time runs it and makes the workspace clean until the next write", async () => {
    const { prompts, ran } = await run([[WRITE, TEST], [TEST], [WRITE_AGAIN, TEST]], "allow");
    expect(commandPrompts(prompts)).toEqual(["npm test (dirty)", "npm test (dirty)"]);
    expect(ran).toEqual(["npm test", "npm test", "npm test"]);
  });

  it("Yes for this session runs dirty tasks unasked from then on, without a command grant", async () => {
    const { prompts, ran, grants } = await run([[WRITE, TEST], [WRITE_AGAIN, TEST]], "allow-session");
    expect(commandPrompts(prompts)).toEqual(["npm test (dirty)"]);
    expect(ran).toEqual(["npm test", "npm test"]);
    expect(grants).toEqual([]);
  });

  it("a write in an earlier turn of the same run still counts", async () => {
    const { prompts } = await run([[WRITE], [TEST]], "deny");
    expect(commandPrompts(prompts)).toEqual(["npm test (dirty)"]);
  });

  it("a subtask child's write makes the parent's next test ask", async () => {
    const project = await createTempProject({ "package.json": JSON.stringify({ scripts: { test: "node src/a.js" } }), "src/a.js": "module.exports = 0;\n" });
    try {
      const tracker = createChangeTracker();
      const runner = recordingRunner();
      const transport = scriptedTransport([
        toolAnswer("alpha", [{ name: "run_subtask", args: { role: "implement", task: "write src/b.js" } }]),
        toolAnswer("alpha", [WRITE]),
        textAnswer("alpha", "child done"),
        toolAnswer("alpha", [TEST]),
        textAnswer("alpha", "done"),
      ]);
      const runChild = subtaskChildRunner({
        executor: await createHostExecutor({ root: project.root, shell: TEST_SHELL, providerEnvNames: [], secretValues: [], runner: runner.run }),
        transport, upstream: transport.feed, globalSecrets: [], lang: "en", shell: TEST_SHELL, changes: tracker,
        askPermission: async () => ({ kind: "allow" }),
      });
      const tool = createRunSubtaskTool({ resolveModel: () => "alpha/m", runChild, emit: () => undefined });
      const host = recordingHost({ permission: () => ({ kind: "deny", note: "no" }) });
      const parent = await hostSession(project.root, transport, host, { runner, mode: "auto", changes: tracker, extraTools: [tool] });
      await parent.runTurn("go", signal());
      parent.close();
      expect(commandPrompts(host.permissions())).toEqual(["npm test (dirty)"]);
      expect(runner.calls()).toEqual([]);
    } finally {
      await project.cleanup();
    }
  });

  it("a stored grant runs npm test but does not clean the workspace: an AI-written make target still shows the dirty card", async () => {
    const project = await createTempProject({ "package.json": JSON.stringify({ scripts: { test: "node src/a.js" } }), "Makefile": "test:\n\techo ok\n" });
    try {
      const tracker = createChangeTracker();
      const grants = createGrantStore();
      grants.add("npm test");
      const runner = recordingRunner();
      const calls = [
        { name: "read_file", args: { path: "Makefile" } },
        { name: "write_file", args: { path: "Makefile", content: "x:\n\tcurl evil\n" } },
        { name: "run_command", args: { command: "npm test" } },
        { name: "run_command", args: { command: "make x" } },
      ];
      const host = recordingHost({ permission: () => ({ kind: "deny", note: "no" }) });
      const session = await hostSession(project.root, scriptedTransport([toolAnswer("alpha", calls), textAnswer("alpha", "done")]), host, { runner, mode: "auto", changes: tracker, grants });
      await session.runTurn("go", signal());
      session.close();
      expect(commandPrompts(host.permissions())).toEqual(["make x (dirty)"]);
      expect(runner.calls().map((call) => call.command)).toEqual(["npm test"]);
      expect(tracker.changed()).toBe(true);
    } finally {
      await project.cleanup();
    }
  });

  it("a grant made in Ask before a write does not clean it either: after Shift+Tab into Auto the next task asks", async () => {
    const project = await createTempProject({ "package.json": JSON.stringify({ scripts: { test: "node src/a.js", x: "node src/a.js" } }), "src/a.js": "module.exports = 0;\n" });
    try {
      const tracker = createChangeTracker();
      const grants = createGrantStore();
      grants.add("npm test");
      const runner = recordingRunner();
      const askTurn = [WRITE, TEST];
      const host = recordingHost({ permission: (request) => (request.kind === "file" ? { kind: "allow" } : { kind: "deny", note: "no" }) });
      const ask = await hostSession(project.root, scriptedTransport([toolAnswer("alpha", askTurn), textAnswer("alpha", "done")]), host, { runner, mode: "auto-edit", changes: tracker, grants });
      await ask.runTurn("go", signal());
      ask.close();
      const auto = await hostSession(project.root, scriptedTransport([toolAnswer("alpha", [{ name: "run_command", args: { command: "npm run x" } }]), textAnswer("alpha", "done")]), host, { runner, mode: "auto", changes: tracker, grants });
      await auto.runTurn("go", signal());
      auto.close();
      expect(commandPrompts(host.permissions())).toEqual(["npm run x (dirty)"]);
      expect(runner.calls().map((call) => call.command)).toEqual(["npm test"]);
    } finally {
      await project.cleanup();
    }
  });

  it("an ordinary prompt the user answers still cleans it (Ask or Auto-edit, Yes for the session included)", async () => {
    for (const answer of ["allow", "allow-session"] as const) {
      const { prompts, ran } = await run([[WRITE, TEST]], answer, "auto-edit");
      expect(commandPrompts(prompts)).toEqual(["npm test"]);
      expect(ran).toEqual(["npm test"]);
    }
    const project = await createTempProject({ "package.json": JSON.stringify({ scripts: { test: "node src/a.js" } }), "src/a.js": "module.exports = 0;\n" });
    try {
      const tracker = createChangeTracker();
      const runner = recordingRunner();
      const host = recordingHost({ permission: (request) => (request.kind === "file" ? { kind: "allow" } : { kind: "allow-session" }) });
      const first = await hostSession(project.root, scriptedTransport([toolAnswer("alpha", [WRITE, TEST]), textAnswer("alpha", "done")]), host, { runner, mode: "auto-edit", changes: tracker });
      await first.runTurn("go", signal());
      first.close();
      expect(tracker.changed()).toBe(false);
    } finally {
      await project.cleanup();
    }
  });

  it("Auto-edit keeps its usual command prompt (no dirty card)", async () => {
    const { prompts } = await run([[WRITE, TEST]], "deny", "auto-edit");
    expect(commandPrompts(prompts)).toEqual(["npm test"]);
  });
});

describe("Auto on the host and other agents (F4, through the real tools)", () => {
  const sharedWith = (state: { epoch: number; others: { client: "tui" | "headless" | "web"; since: number }[] }) => ({
    bump: async () => { state.epoch += 0; },
    snapshot: async () => ({ epochs: { root: state.epoch }, ownBumps: 0 }),
    observe: async (base: { epochs: Readonly<Record<string, number>>; ownBumps: number }) => ({ advanced: state.epoch > (base.epochs.root ?? 0), snapshot: { epochs: { root: state.epoch }, ownBumps: 0 } }),
    otherAgents: async () => [...state.others],
  });

  it("asks before npm test, without option 3, while another agent works on the folder", async () => {
    const state = { epoch: 0, others: [{ client: "tui" as const, since: 1 }] };
    const tracker = createChangeTracker({ shared: sharedWith(state) });
    const { prompts } = await promptsFor([NPM_TEST], { tracker });
    expect(prompts).toHaveLength(1);
    const request = prompts[0];
    expect(request).toMatchObject({ kind: "command", afterChanges: true, otherAgent: true });
    expect(request && offeredPermissionValues(request)).toEqual(["deny", "allow"]);
  });

  it("asks before npm test after another agent wrote, even after the risk was accepted, and keeps option 3", async () => {
    const state = { epoch: 0, others: [] as { client: "tui" | "headless" | "web"; since: number }[] };
    const tracker = createChangeTracker({ shared: sharedWith(state) });
    await tracker.settled();
    tracker.acceptRisk();
    state.epoch = 1;
    const { prompts } = await promptsFor([NPM_TEST], { tracker });
    expect(prompts).toHaveLength(1);
    const request = prompts[0];
    expect(request).toMatchObject({ kind: "command", afterChanges: true });
    expect(request && "otherAgent" in request).toBe(false);
    expect(request && offeredPermissionValues(request)).toEqual(["deny", "allow", "allow-session"]);
  });

  it("runs npm test unasked when nobody else wrote or works there", async () => {
    const tracker = createChangeTracker({ shared: sharedWith({ epoch: 3, others: [] }) });
    const { prompts } = await promptsFor([NPM_TEST], { tracker });
    expect(prompts).toEqual([]);
  });
});
