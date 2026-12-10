/**
 * runApp's -p branch on a folder never opened and with a mistyped --model (a6#0, a5#9, a1#9, a3#1):
 * the folder is still refused without a flag (exit 2, no request sent), `--trust` on the command itself
 * trusts it, saves that and runs, and a --model the gateway cannot resolve stops before any request.
 * A local mock upstream answers; live model discovery is stubbed, so nothing leaves the machine.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as Embedded from "../src/agent/gateway/embedded.js";
import type * as LiveCatalog from "../src/providers/live-catalog.js";
import type * as Term from "../src/lib/term.js";

const io = vi.hoisted(() => ({ stdout: [] as string[], stderr: [] as string[], upstream: "", requests: 0 }));

vi.mock("../src/lib/term.js", async (original) => {
  const real = await original<typeof Term>();
  return { ...real, out: { ...real.out, line: (text = ""): void => { io.stdout.push(text); }, error: (text: string): void => { io.stderr.push(text); } } };
});

vi.mock("../src/agent/gateway/embedded.js", async (original) => {
  const real = await original<typeof Embedded>();
  const { keysFor, testCatalog, testConfig } = await import("./helpers/fixtures.js");
  return {
    ...real,
    startEmbeddedGateway: (options: Embedded.EmbeddedOptions = {}) => real.startEmbeddedGateway({
      ...options,
      usagePath: false,
      load: async () => ({ config: testConfig(), catalog: testCatalog({ alpha: io.upstream, beta: "http://127.0.0.1:9/v1" }), keys: keysFor("ALPHA_API_KEY") }),
    }),
  };
});

vi.mock("../src/providers/live-catalog.js", async (original) => ({ ...await original<typeof LiveCatalog>(), discoverAllReadyModels: async () => [] }));

const { runApp } = await import("../src/app/main.js");
const { readAppState, trustProject } = await import("../src/app/app-state.js");
const { setLang } = await import("../src/lib/lang.js");
const { liveMarkers } = await import("../src/lib/project-presence.js");
const { chatJson, replyJson, startMockUpstream } = await import("./helpers/fixtures.js");
const { createTempProject } = await import("./helpers/temp-project.js");

const cleanup: Array<() => Promise<void>> = [];
let root: string;
let stderrWrites: string[];

beforeEach(async () => {
  io.stdout = [];
  io.stderr = [];
  io.requests = 0;
  stderrWrites = [];
  setLang("en");
  const home = await createTempProject();
  cleanup.push(home.cleanup);
  vi.stubEnv("FREEVIBE_HOME", home.root);
  const project = await createTempProject({ "package.json": "{}" });
  cleanup.push(project.cleanup);
  root = project.root;
  vi.spyOn(process, "cwd").mockReturnValue(root);
  vi.spyOn(process.stderr, "write").mockImplementation((chunk: string | Uint8Array): boolean => { stderrWrites.push(String(chunk)); return true; });
  const upstream = await startMockUpstream((_request, res) => {
    io.requests += 1;
    replyJson(res, 200, chatJson("hello from the mock"));
  });
  cleanup.push(upstream.close);
  io.upstream = upstream.url;
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const close of cleanup.splice(0).reverse()) await close();
  setLang("en");
});

const run = (flags: Record<string, string | boolean>) => runApp({ args: [], flags: { prompt: "hi", model: "alpha/alpha-coder", ...flags } });
const trusted = async (): Promise<boolean> => (await readAppState()).trustedFolders[root] === true;

describe("-p in a folder never opened", () => {
  it("is refused with both ways forward, and nothing is sent or saved", async () => {
    expect(await run({})).toBe(2);
    expect(io.stderr).toEqual(['This folder is not trusted yet. Run "freevibe" here once and choose "Yes, trust this folder and start", or add --trust to this command to trust it now.']);
    expect(io.stdout).toEqual([]);
    expect(io.requests).toBe(0);
    expect(await trusted()).toBe(false);
    expect(await liveMarkers()).toEqual([]);
  });

  it("says it in Spanish", async () => {
    setLang("es");
    expect(await run({})).toBe(2);
    expect(io.stderr).toEqual(['Esta carpeta aún no es de confianza. Ejecuta "freevibe" aquí una vez y elige «Sí, confiar en esta carpeta y empezar», o añade --trust a este comando para confiar en ella ahora.']);
  });

  it("--trust=false is not consent", async () => {
    expect(await run({ trust: "false" })).toBe(2);
    expect(io.requests).toBe(0);
    expect(await trusted()).toBe(false);
  });

  it("--trust on the command trusts the folder, says so on stderr, runs the task and keeps the folder trusted", async () => {
    expect(await run({ trust: true })).toBe(0);
    expect(io.stdout).toEqual(["hello from the mock"]);
    expect(io.stderr).toEqual([]);
    expect(stderrWrites.join("")).toContain(`! Trusted this folder from now on (--trust): ${root}.`);
    expect(await trusted()).toBe(true);
    expect((await readAppState()).privacyAck).toBe(true);
    io.stdout = [];
    stderrWrites = [];
    expect(await run({})).toBe(0);
    expect(io.stdout).toEqual(["hello from the mock"]);
    expect(stderrWrites.join("")).not.toContain("Trusted this folder");
  });

  it("--trust without -p is an error, not a silent trust", async () => {
    expect(await runApp({ args: [], flags: { trust: true } })).toBe(2);
    expect(io.stderr).toEqual(["--trust requires -p."]);
    expect(await trusted()).toBe(false);
  });
});

describe("-p --model with a name that does not exist", () => {
  it("exits 2 with the reason before any request", async () => {
    await trustProject(root);
    expect(await run({ model: "nonexistent-model-xyz" })).toBe(2);
    expect(io.stderr).toEqual(["No model called «nonexistent-model-xyz». Model names look like <provider>/<model>. See them all with: freevibe models"]);
    expect(io.stdout).toEqual([]);
    expect(io.requests).toBe(0);
    expect(await liveMarkers()).toEqual([]);
  });

  it("a name the gateway resolves still runs", async () => {
    await trustProject(root);
    expect(await run({ model: "alpha/alpha-coder" })).toBe(0);
    expect(io.stdout).toEqual(["hello from the mock"]);
  });
});
