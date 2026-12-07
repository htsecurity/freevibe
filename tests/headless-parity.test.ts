/**
 * A4 item 4: `freevibe -p` builds its session through the same factory as the app, so it gets the web
 * tools and the /maxcost ceiling; --max-requests and --max-time (ported from the Codex runner) bound a
 * run, and the deadline exits 6. A local mock upstream only: no web fetch, no model calls.
 */
import { afterEach, describe, expect, it } from "vitest";
import { parseArgs } from "../src/cli.js";
import { createHostExecutor } from "../src/agent/exec/host-executor.js";
import { startEmbeddedGateway } from "../src/agent/gateway/embedded.js";
import { runHeadless, type HeadlessOptions } from "../src/agent/headless.js";
import { parseRunLimits } from "../src/agent/headless-limits.js";
import { chatJson, keysFor, replyJson, startMockUpstream, testCatalog, testConfig } from "./helpers/fixtures.js";
import { fakeSandboxExecutor } from "./helpers/fake-sandbox-executor.js";
import { createTempProject } from "./helpers/temp-project.js";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

type Body = Record<string, unknown> & { readonly messages: Array<{ role: string }>; readonly tools?: Array<{ function: { name: string } }> };
type Reply = (body: Body, res: Parameters<typeof replyJson>[0]) => void;

const toolCall = (id: string, name: string, args: object) => ({
  ...chatJson(""),
  choices: [{ index: 0, message: { role: "assistant", tool_calls: [{ id, type: "function", function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: "tool_calls" }],
});

/** A project, a mock upstream answering with `reply`, and an embedded gateway on it. */
async function setup(reply: Reply, files: Record<string, string> = {}): Promise<{ readonly options: Omit<HeadlessOptions, "prompt">; readonly bodies: () => readonly Body[] }> {
  const project = await createTempProject(files);
  cleanup.push(project.cleanup);
  let bodies: readonly Body[] = [];
  const upstream = await startMockUpstream(({ body }, res) => {
    const typed = body as Body;
    bodies = [...bodies, typed];
    reply(typed, res);
  });
  cleanup.push(upstream.close);
  const gateway = await startEmbeddedGateway({ load: async () => ({ config: testConfig(), catalog: testCatalog({ alpha: upstream.url, beta: "http://127.0.0.1:9/v1" }), keys: keysFor("ALPHA_API_KEY") }), usagePath: false });
  cleanup.push(gateway.close);
  const executor = await createHostExecutor({ root: project.root, providerEnvNames: [], secretValues: gateway.secrets() });
  return { options: { executor, gateway, lang: "en" }, bodies: () => bodies };
}

describe("-p gets the app's session setup", () => {
  it("on the host, offers web_search and web_fetch with or without --allow-web (web_fetch keeps to the docs allowlist without it: headless-web-hosts)", async () => {
    const { options, bodies } = await setup((_body, res) => replyJson(res, 200, chatJson("hola")));
    expect((await runHeadless({ ...options, prompt: "hola" })).code).toBe(0);
    expect((bodies()[0]?.tools ?? []).map((tool) => tool.function.name)).toEqual(expect.arrayContaining(["web_search", "web_fetch"]));
    expect((await runHeadless({ ...options, prompt: "hola", allowWeb: true })).code).toBe(0);
    expect((bodies()[1]?.tools ?? []).map((tool) => tool.function.name)).toEqual(expect.arrayContaining(["web_search", "web_fetch"]));
  });

  it("in a sandbox, offers the web tools without the flag", async () => {
    const { options, bodies } = await setup((_body, res) => replyJson(res, 200, chatJson("hola")));
    const copy = await createTempProject();
    const real = await createTempProject();
    cleanup.push(copy.cleanup, real.cleanup);
    const { executor } = fakeSandboxExecutor({ root: copy.root, projectRoot: real.root });
    expect((await runHeadless({ ...options, executor, prompt: "hola" })).code).toBe(0);
    expect((bodies()[0]?.tools ?? []).map((tool) => tool.function.name)).toEqual(expect.arrayContaining(["web_search", "web_fetch"]));
  });

  it("parses --allow-web as a switch, and --allow-web=<hosts> or --allow-web <hosts> as a host list", () => {
    expect(parseArgs(["-p", "hola", "--allow-web"]).flags["allow-web"]).toBe(true);
    expect(parseArgs(["-p", "hola", "--allow-web", "--sandbox"]).flags).toMatchObject({ "allow-web": true, sandbox: true });
    expect(parseArgs(["-p", "hola", "--allow-web=a.com,b.org"]).flags["allow-web"]).toBe("a.com,b.org");
    expect(parseArgs(["-p", "hola", "--allow-web", "a.com,b.org"])).toMatchObject({ command: undefined, flags: { "allow-web": "a.com,b.org" } });
  });

  it("keeps every --allow-web occurrence, in order (review D-R3-2)", () => {
    expect(parseArgs(["-p", "hola", "--allow-web=a.com", "--allow-web", "b.com", "--allow-web=TRUE", "--allow-web"]).allowWeb).toEqual(["a.com", "b.com", "TRUE", true]);
    expect(parseArgs(["-p", "hola", "--allow-web=a.com"]).allowWeb).toEqual(["a.com"]);
    expect(parseArgs(["-p", "hola"])).not.toHaveProperty("allowWeb");
  });

  it("honours the saved /maxcost ceiling for a paid model", async () => {
    const { options, bodies } = await setup((body, res) =>
      replyJson(res, 200, body.messages.some(({ role }) => role === "tool") ? chatJson("done") : toolCall("ls", "list_files", { path: "." })));
    // One paid answer (the price table's default for an unknown model) passes a one-millionth-dollar ceiling.
    const result = await runHeadless({ ...options, prompt: "look", model: "alpha/alpha-coder", budgetUsd: 0.000001 });
    expect(result.summary.stoppedBy).toBe("budget");
    expect(bodies()).toHaveLength(1);
  });

  it("a saved ceiling of 0 means free models only: a paid model is not sent", async () => {
    const { options, bodies } = await setup((_body, res) => replyJson(res, 200, chatJson("hola")));
    const result = await runHeadless({ ...options, prompt: "hola", model: "alpha/alpha-coder", budgetUsd: 0 });
    expect(result.summary.stoppedBy).toBe("budget");
    expect(bodies()).toHaveLength(0);
  });

  it("five identical reads get a note, not a stop (already true at HEAD)", async () => {
    const { options } = await setup((body, res) => {
      const tools = body.messages.filter(({ role }) => role === "tool").length;
      replyJson(res, 200, tools < 5 ? toolCall(`r${tools}`, "read_file", { path: "a.txt" }) : chatJson("read it"));
    }, { "a.txt": "hello\n" });
    const result = await runHeadless({ ...options, prompt: "read a.txt" });
    expect(result.summary.stoppedBy).toBe("done");
    expect(result.code).toBe(0);
  });
});

describe("--max-requests and --max-time", () => {
  it("parses as value flags", () => {
    expect(parseArgs(["-p", "task", "--max-time", "3h", "--max-requests", "50"]).flags).toMatchObject({ prompt: "task", "max-time": "3h", "max-requests": "50" });
  });

  it("keeps Codex's ranges: 10-1000 requests, 15m-12h, and no defaults when absent", () => {
    expect(parseRunLimits(undefined, undefined)).toEqual({});
    expect(parseRunLimits("50", "90m")).toEqual({ maxRequests: 50, durationMs: 90 * 60_000 });
    expect(parseRunLimits("1000", "12h")).toEqual({ maxRequests: 1000, durationMs: 12 * 60 * 60_000 });
    expect(parseRunLimits("10", "15m")).toEqual({ maxRequests: 10, durationMs: 15 * 60_000 });
    for (const [requests, time] of [["9", undefined], ["1001", undefined], ["5x", undefined], [true, undefined], [undefined, "14m"], [undefined, "13h"], [undefined, "3d"], [undefined, true]] as const) {
      expect(parseRunLimits(requests, time)).toBeUndefined();
    }
  });

  it("--max-requests is a hard cap: the run stops there and exits 6", async () => {
    let n = 0;
    const { options, bodies } = await setup((_body, res) => {
      n += 1;
      replyJson(res, 200, toolCall(`r${n}`, "read_file", { path: "a.txt", offset: n }));
    }, { "a.txt": "hello\n" });
    const result = await runHeadless({ ...options, prompt: "read", maxRequests: 3, mode: "auto-edit" });
    expect(result.summary.stoppedBy).toBe("step-cap");
    expect(result.code).toBe(6);
    expect(bodies()).toHaveLength(3);
  });

  it("the deadline aborts a hanging run and exits 6", async () => {
    // Never answers; the response is destroyed at cleanup so the mock server can close.
    const { options } = await setup((_body, res) => { cleanup.push(async () => { res.destroy(); }); });
    const result = await runHeadless({ ...options, prompt: "hang", deadlineMs: 50 });
    expect(result.code).toBe(6);
  });
});
