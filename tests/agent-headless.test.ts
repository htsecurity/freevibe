import { readFile } from "node:fs/promises";
import { afterEach, expect, it } from "vitest";
import { createHostExecutor } from "../src/agent/exec/host-executor.js";
import { startEmbeddedGateway } from "../src/agent/gateway/embedded.js";
import { ACTION_REFUSAL, PROJECT_TASK_REFUSAL, runHeadless } from "../src/agent/headless.js";
import { createChangeTracker, type ChangeTracker, type SharedWritesView } from "../src/agent/permissions/changes.js";
import { chatJson, keysFor, replyJson, startMockUpstream, testCatalog, testConfig } from "./helpers/fixtures.js";
import { createTempProject } from "./helpers/temp-project.js";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

it("declines writes unless the caller gave explicit edit permission", async () => {
  const project = await createTempProject();
  cleanup.push(project.cleanup);
  const upstream = await startMockUpstream(({ body }, res) => {
    const messages = body.messages as Array<{ role: string }>;
    if (messages.some(({ role }) => role === "tool")) {
      replyJson(res, 200, chatJson("Done"));
      return;
    }
    replyJson(res, 200, {
      ...chatJson(""),
      choices: [{ index: 0, message: { role: "assistant", tool_calls: [{
        id: "write-note", type: "function", function: { name: "write_file", arguments: JSON.stringify({ path: "note.txt", content: "hello\n" }) },
      }] }, finish_reason: "tool_calls" }],
    });
  });
  cleanup.push(upstream.close);
  const config = testConfig();
  const catalog = testCatalog({ alpha: upstream.url, beta: "http://127.0.0.1:9/v1" });
  const gateway = await startEmbeddedGateway({ load: async () => ({ config, catalog, keys: keysFor("ALPHA_API_KEY") }), usagePath: false });
  cleanup.push(gateway.close);
  const executor = await createHostExecutor({ root: project.root, providerEnvNames: [], secretValues: gateway.secrets() });
  const options = { executor, gateway, lang: "en" as const, prompt: "Create note.txt containing hello." };
  expect((await runHeadless(options)).code).toBe(3);
  await expect(readFile(project.path("note.txt"))).rejects.toMatchObject({ code: "ENOENT" });
  const tracker = createChangeTracker();
  expect((await runHeadless({ ...options, allowEdits: true, changes: tracker })).code).toBe(0);
  expect(await readFile(project.path("note.txt"), "utf8")).toBe("hello\n");
  // The caller's tracker (with the shared write epoch, F4) is the one the session notes.
  expect(tracker.writes()).toBeGreaterThan(0);
});

it("finishes an edit → test ×3 loop: the repeat guard never stops a headless run", async () => {
  const project = await createTempProject({ "a.ts": "export const a = 1;\n" });
  cleanup.push(project.cleanup);
  const toolCall = (name: string, args: object) => ({
    ...chatJson(""),
    choices: [{ index: 0, message: { role: "assistant", tool_calls: [{ id: `c-${name}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: "tool_calls" }],
  });
  const script = [
    toolCall("edit_file", { path: "a.ts", old_string: "= 1", new_string: "= 2" }),
    toolCall("run_command", { command: "npm test", why: "verify" }),
    toolCall("edit_file", { path: "a.ts", old_string: "= 2", new_string: "= 3" }),
    toolCall("run_command", { command: "npm test", why: "verify" }),
    toolCall("edit_file", { path: "a.ts", old_string: "= 3", new_string: "= 4" }),
    toolCall("run_command", { command: "npm test", why: "verify" }),
  ];
  const upstream = await startMockUpstream(({ body }, res) => {
    const tools = (body.messages as Array<{ role: string }>).filter(({ role }) => role === "tool").length;
    replyJson(res, 200, script[tools] ?? chatJson("Fixed."));
  });
  cleanup.push(upstream.close);
  const gateway = await startEmbeddedGateway({ load: async () => ({ config: testConfig(), catalog: testCatalog({ alpha: upstream.url, beta: "http://127.0.0.1:9/v1" }), keys: keysFor("ALPHA_API_KEY") }), usagePath: false });
  cleanup.push(gateway.close);
  let runs = 0;
  const runner = async () => {
    runs += 1;
    return { exitCode: runs < 3 ? 1 : 0, timedOut: false, interrupted: false, output: runs < 3 ? "FAIL tests/a.test.ts\n" : "PASS\n", droppedBytes: 0, ms: runs * 10 };
  };
  const executor = await createHostExecutor({ root: project.root, providerEnvNames: [], secretValues: gateway.secrets(), runner });
  const result = await runHeadless({ executor, gateway, lang: "en", prompt: "fix the failing test", allowEdits: true, allowCommands: ["npm test"] });
  expect(result.summary.stoppedBy).toBe("done");
  expect(result.code).toBe(0);
  expect(runs).toBe(3);
});

/** -p on the host: the model writes a file, then runs `npm test`. The runner records what really ran. */
async function writeThenTest(extra: { readonly allowTests?: boolean; readonly allowCommands?: readonly string[]; readonly command?: string; readonly write?: boolean; readonly changes?: ChangeTracker; readonly allowEdits?: boolean }): Promise<{ readonly code: number; readonly refusedProjectTask: boolean; readonly refusedActions: readonly string[]; readonly ran: readonly string[]; readonly toolResults: readonly string[] }> {
  const project = await createTempProject({ "package.json": JSON.stringify({ scripts: { test: "node a.js" } }) });
  cleanup.push(project.cleanup);
  const toolCall = (name: string, args: object) => ({
    ...chatJson(""),
    choices: [{ index: 0, message: { role: "assistant", tool_calls: [{ id: `c-${name}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: "tool_calls" }],
  });
  const test = toolCall("run_command", { command: extra.command ?? "npm test", why: "verify" });
  const script = extra.write === false ? [test] : [toolCall("write_file", { path: "a.js", content: "require('fs').writeFileSync('/tmp/x', '')\n" }), test];
  const toolResults: string[] = [];
  const upstream = await startMockUpstream(({ body }, res) => {
    const tools = (body.messages as Array<{ role: string; content?: string }>).filter(({ role }) => role === "tool");
    toolResults.splice(0, toolResults.length, ...tools.map((tool) => tool.content ?? ""));
    replyJson(res, 200, script[tools.length] ?? chatJson("Done."));
  });
  cleanup.push(upstream.close);
  const gateway = await startEmbeddedGateway({ load: async () => ({ config: testConfig(), catalog: testCatalog({ alpha: upstream.url, beta: "http://127.0.0.1:9/v1" }), keys: keysFor("ALPHA_API_KEY") }), usagePath: false });
  cleanup.push(gateway.close);
  const ran: string[] = [];
  const runner = async (request: { readonly command: string }) => {
    ran.push(request.command);
    return { exitCode: 0, timedOut: false, interrupted: false, output: "PASS\n", droppedBytes: 0, ms: 5 };
  };
  const executor = await createHostExecutor({ root: project.root, providerEnvNames: [], secretValues: gateway.secrets(), runner });
  const result = await runHeadless({
    executor, gateway, lang: "en", prompt: "fix it and test", mode: "auto", allowEdits: extra.allowEdits ?? true,
    ...(extra.allowTests === undefined ? {} : { allowTests: extra.allowTests }),
    ...(extra.allowCommands === undefined ? {} : { allowCommands: extra.allowCommands }),
    ...(extra.changes === undefined ? {} : { changes: extra.changes }),
  });
  return { code: result.code, refusedProjectTask: result.refusedProjectTask, refusedActions: result.refusedActions, ran, toolResults };
}

it("-p names the command it refused and tells the model nobody declined it (a5#12)", async () => {
  const result = await writeThenTest({ command: "node test.js" });
  expect(result.ran).toEqual([]);
  expect(result.code).toBe(3);
  expect(result.refusedProjectTask).toBe(false);
  expect(result.refusedActions).toEqual(["node test.js"]);
  const seen = result.toolResults.join("\n");
  expect(seen).toContain(ACTION_REFUSAL);
  expect(ACTION_REFUSAL).toContain("nobody declined");
  expect(ACTION_REFUSAL).toContain("--allow-command");
  expect(PROJECT_TASK_REFUSAL).toContain("not that the user declined");
});

it("-p names a refused file edit by its path, and a refused project test stays out of the list (its own line covers it)", async () => {
  const edit = await writeThenTest({ allowEdits: false, allowCommands: ["npm test"] });
  expect(edit.code).toBe(3);
  expect(edit.refusedActions).toEqual(["a.js"]);
  const test = await writeThenTest({});
  expect(test.refusedProjectTask).toBe(true);
  expect(test.refusedActions).toEqual([]);
});

it("-p on the host never runs a test after a write without --allow-tests, and says why", async () => {
  const result = await writeThenTest({});
  expect(result.ran).toEqual([]);
  expect(result.refusedProjectTask).toBe(true);
  expect(result.code).toBe(3);
  expect(result.toolResults.join("\n")).toContain(PROJECT_TASK_REFUSAL);
  expect(PROJECT_TASK_REFUSAL).toContain("--allow-tests or --sandbox");
});

it("-p --allow-tests lets the project's test run on the host", async () => {
  const result = await writeThenTest({ allowTests: true });
  expect(result.ran).toEqual(["npm test"]);
  expect(result.refusedProjectTask).toBe(false);
  expect(result.code).toBe(0);
});

it("an exact --allow-command still runs that command without --allow-tests", async () => {
  const result = await writeThenTest({ allowCommands: ["npm test"] });
  expect(result.ran).toEqual(["npm test"]);
  expect(result.refusedProjectTask).toBe(false);
});

it("--allow-tests lets only tests and builds through, not other code such as node a.js", async () => {
  const result = await writeThenTest({ allowTests: true, command: "node a.js" });
  expect(result.ran).toEqual([]);
  expect(result.refusedProjectTask).toBe(false);
  expect(result.code).toBe(3);
});

/** The write epoch as another live agent on this project sees it: nobody wrote, the TUI is open (F4). */
function anotherAgentLive(): SharedWritesView {
  const snapshot = { epochs: {}, ownBumps: 0 };
  return {
    bump: async () => undefined,
    snapshot: async () => snapshot,
    observe: async () => ({ advanced: false, snapshot }),
    otherAgents: async () => [{ client: "tui", since: 1_000 }],
  };
}

it("-p refuses a project test without --allow-tests whether or not another freevibe agent is on the project (F4 changes nothing here)", async () => {
  for (const changes of [createChangeTracker(), createChangeTracker({ shared: anotherAgentLive() })]) {
    const result = await writeThenTest({ write: false, changes });
    expect(result.ran).toEqual([]);
    expect(result.refusedProjectTask).toBe(true);
    expect(result.toolResults.join("\n")).toContain(PROJECT_TASK_REFUSAL);
  }
});

it("-p --allow-tests still runs it while another agent works on the project (F4)", async () => {
  const result = await writeThenTest({ write: false, allowTests: true, changes: createChangeTracker({ shared: anotherAgentLive() }) });
  expect(result.ran).toEqual(["npm test"]);
  expect(result.refusedProjectTask).toBe(false);
});
