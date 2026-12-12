/**
 * P88 (web spec D11, RF-5, RF-6) through runApp's -p branch, not the modules alone: the headless presence
 * marker lives exactly as long as the run, the "also open in the web panel" line goes to stderr only,
 * `-p -c` of a session another process writes and `-p --sandbox` on a copy another process has open
 * both exit 2 with their line, and `-p --json` prints the recorded event stream (timings normalised).
 * A local mock upstream answers; the live model discovery is stubbed, so nothing leaves the machine.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as Embedded from "../src/agent/gateway/embedded.js";
import type * as LiveCatalog from "../src/providers/live-catalog.js";
import type * as Term from "../src/lib/term.js";

const io = vi.hoisted(() => ({ stdout: [] as string[], stderr: [] as string[], clientsDuringRun: [] as string[][], upstream: "", writeFirst: false, fail: undefined as 502 | 429 | 401 | undefined }));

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
const { trustProject, updateAppState } = await import("../src/app/app-state.js");
const { sandboxOpenLockFile } = await import("../src/agent/sandbox/manager.js");
const { createSessionStore } = await import("../src/agent/session-store.js");
const { setLang } = await import("../src/lib/lang.js");
const { freevibePaths } = await import("../src/lib/paths.js");
const { processStartedAt } = await import("../src/lib/process-lock.js");
const { liveMarkers, markProject, rootKey } = await import("../src/lib/project-presence.js");
const { chatJson, replyJson, startMockUpstream } = await import("./helpers/fixtures.js");
const { createTempProject } = await import("./helpers/temp-project.js");

const FIXTURE = join(import.meta.dirname, "fixtures", "headless-json-run.jsonl");
const FAILED_FIXTURE = join(import.meta.dirname, "fixtures", "headless-json-model-failed.jsonl");
const BUSY_FIXTURE = join(import.meta.dirname, "fixtures", "headless-json-model-busy.jsonl");
const cleanup: Array<() => Promise<void>> = [];
let root: string;
let sleeper: ChildProcess | undefined;

beforeEach(async () => {
  io.stdout = [];
  io.stderr = [];
  io.clientsDuringRun = [];
  io.writeFirst = false;
  io.fail = undefined;
  setLang("es");
  const project = await createTempProject({ "package.json": "{}" });
  cleanup.push(project.cleanup);
  root = project.root;
  vi.spyOn(process, "cwd").mockReturnValue(root);
  const upstream = await startMockUpstream(async ({ body }, res) => {
    io.clientsDuringRun.push((await liveMarkers()).map((marker) => marker.client));
    if (io.fail === 502 || io.fail === 401) { replyJson(res, io.fail, { error: { message: "upstream down" } }); return; }
    // Past the loop's 120 s countdown, so the run never sits in a live wait.
    if (io.fail === 429) { replyJson(res, 429, { error: { message: "rate limited" } }, { "retry-after": "3600" }); return; }
    const answered = (body.messages as Array<{ role: string }>).some(({ role }) => role === "tool");
    if (io.writeFirst && !answered) {
      replyJson(res, 200, { ...chatJson(""), choices: [{ index: 0, message: { role: "assistant", tool_calls: [{ id: "w", type: "function", function: { name: "write_file", arguments: JSON.stringify({ path: "nota.txt", content: "hola\n" }) } }] }, finish_reason: "tool_calls" }] });
      return;
    }
    replyJson(res, 200, chatJson("hola desde el mock"));
  });
  cleanup.push(upstream.close);
  io.upstream = upstream.url;
  await trustProject(root);
});

afterEach(async () => {
  sleeper?.kill();
  sleeper = undefined;
  vi.restoreAllMocks();
  for (const close of cleanup.splice(0).reverse()) await close();
  setLang("en");
});

const run = (flags: Record<string, string | boolean>) => runApp({ args: [], flags: { prompt: "hola", model: "alpha/alpha-coder", ...flags } });

/** A lock file held by another live process (a sleeping child with its real start time). */
async function heldByAnotherProcess(file: string): Promise<void> {
  sleeper = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { stdio: "ignore" });
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  await writeFile(file, JSON.stringify({ pid: sleeper.pid, started: await processStartedAt(sleeper.pid ?? 0), token: "0123456789abcdef01234567" }), { mode: 0o600 });
}

/** Timings and ids differ per run; everything else must match the recording. */
function normalised(lines: readonly string[]): string {
  return lines.map((line) => JSON.stringify(JSON.parse(line), (name, value: unknown) => {
    if (typeof value === "number" && /(ms|Ms|latency|At|elapsed)$/u.test(name)) return 0;
    return value;
  })).join("\n");
}

describe("-p and the presence marker (D11)", () => {
  it("marks the project while the turn runs and removes the marker afterwards", async () => {
    expect(await run({})).toBe(0);
    expect(io.clientsDuringRun).toEqual([["headless"]]);
    expect(await liveMarkers()).toEqual([]);
    expect(io.stdout).toEqual(["hola desde el mock"]);
  });

  it("prints the web-panel line on stderr only when the web panel holds the project", async () => {
    const web = await markProject(root, "web", { origin: "http://127.0.0.1:4141" });
    try {
      expect(await run({})).toBe(0);
    } finally {
      await web.release();
    }
    expect(io.stderr).toEqual(["Este proyecto también está abierto en el panel web (http://127.0.0.1:4141). Los dos podéis cambiar los mismos archivos."]);
    expect(io.stdout.join("\n")).not.toContain("panel web");
  });
});

describe("-p refusals for work another process holds", () => {
  it("-p -c exits 2 when the last session is being written by another process (RF-6)", async () => {
    const other = createSessionStore({ redactor: { redact: (text) => text } }).start(root);
    await other.append({ role: "user", text: "de otra ventana" });
    await other.release();
    await heldByAnotherProcess(join(freevibePaths().locks, "sessions", `${other.id}.lock`));

    expect(await run({ continue: true })).toBe(2);
    expect(io.stderr).toEqual(["Esa sesión está abierta en otra ventana de freevibe (la terminal o el panel web). Ciérrala allí o elige otra."]);
    expect(io.clientsDuringRun).toEqual([]);
    expect(await liveMarkers()).toEqual([]);
  });

  it("-p --sandbox exits 2 when another process has the project's sandbox open (RF-5)", async () => {
    await heldByAnotherProcess(sandboxOpenLockFile(root));

    expect(await run({ sandbox: true })).toBe(2);
    expect(io.stderr).toEqual(["El sandbox de este proyecto lo está usando otra ventana de freevibe."]);
    expect(io.clientsDuringRun).toEqual([]);
    expect(await liveMarkers()).toEqual([]);
  });
});

describe("-p --json", () => {
  it("prints the recorded event stream (timings normalised)", async () => {
    expect(await run({ json: true })).toBe(0);
    if (process.env.FREEVIBE_RECORD_FIXTURES === "1") await writeFile(FIXTURE, `${io.stdout.join("\n")}\n`);
    expect(normalised(io.stdout)).toBe(normalised((await readFile(FIXTURE, "utf8")).trim().split("\n")));
  });
});

describe("-p and the cross-process write epoch (F4)", () => {
  it("a -p run that writes has bumped the project's epoch as freevibe -p by the time it returns", async () => {
    io.writeFirst = true;
    expect(await run({ "allow-edits": true })).toBe(0);
    expect(await readFile(join(root, "nota.txt"), "utf8")).toBe("hola\n");
    const canonical = await realpath(root);
    const record: unknown = JSON.parse(await readFile(join(freevibePaths().locks, rootKey(canonical), "writes.json"), "utf8"));
    expect(record).toMatchObject({ root: canonical, epoch: 1, client: "headless" });
  });
});

describe("-p with one model for everything (the team off, spec 2026-12-11)", () => {
  it("-p --model freevibe/agent with the team off exits 2 and names Equipo de modelos; with the team on it runs as today", async () => {
    const refused = { code: await run({ model: "freevibe/agent" }), stderr: io.stderr.join("\n") };
    expect(refused.code).toBe(2);
    expect(refused.stderr).toMatch(/Equipo de modelos/u);
    expect(refused.stderr).toMatch(/\/ajustes → Avanzado/u);
    expect(io.clientsDuringRun).toEqual([]);
    await updateAppState((state) => ({ ...state, modelTeam: true }));
    io.stderr = [];
    const teamOn = { code: await run({ model: "freevibe/agent" }) };
    expect(teamOn.code).toBe(0);
    expect(io.stdout).toContain("hola desde el mock");
  });

  it("-p --model freevibe/agent-private (Privado) is allowed with the team off", async () => {
    // Exit 2 is both the refusal and an unknown model: Privado passes both checks and the run starts
    // (the test catalog has no local model, so its turn then fails with 1).
    const code = await run({ model: "freevibe/agent-private" });
    expect(code).not.toBe(2);
    expect(io.stderr.join("\n")).not.toMatch(/Equipo de modelos/u);
  });

  it("-p with the team off keeps a project pinned to the local-only route: it runs there, never on a cloud model", async () => {
    await updateAppState((state) => ({ ...state, projectModels: { ...state.projectModels, [root]: "freevibe/agent-local" } }));
    const code = await runApp({ args: [], flags: { prompt: "hola" } });
    // The test catalog has no local model, so the turn fails (1), but it was not refused (2) nor sent to the cloud mock.
    expect(code).toBe(1);
    expect(io.stderr.join("\n")).not.toMatch(/No hay ningún modelo gratis listo/u);
    expect(io.clientsDuringRun).toEqual([]);
  });

  it("-p with the team off and no free model anywhere exits 2 and names --model and /conectar instead of running a route", async () => {
    const code = await runApp({ args: [], flags: { prompt: "hola" } });
    expect(code).toBe(2);
    expect(io.stderr.join("\n")).toMatch(/--model/u);
    expect(io.stderr.join("\n")).toMatch(/\/conectar/u);
    expect(io.clientsDuringRun).toEqual([]);
  });
});

describe("-p when the one model fails (the team off, spec 2026-12-11 Task 2)", () => {
  const stderr = (): string => io.stderr.join("\n");

  it("a failed single-model run names the model and how to change it, and exits 1", async () => {
    io.fail = 502;
    const code = await run({});
    expect(code).toBe(1);
    expect(stderr()).toMatch(/alpha\/alpha-coder/u);
    expect(stderr()).toMatch(/--model/u);
    expect(stderr()).toMatch(/\/modelo/u);
  });

  it("a rejected key (an upstream 401) is not the model failing: exit 1 without «no responde»", async () => {
    io.fail = 401;
    const code = await run({});
    expect(code).toBe(1);
    expect(stderr()).not.toMatch(/no responde/u);
  });

  it("a long 429 on the one model also names it and exits 1, not 4", async () => {
    io.fail = 429;
    const code = await run({});
    expect(code).toBe(1);
    expect(stderr()).toMatch(/alpha\/alpha-coder no responde/u);
  });

  it("with the team on a long 429 still exits 4 and names no model change", async () => {
    await updateAppState((state) => ({ ...state, modelTeam: true }));
    io.fail = 429;
    const code = await run({});
    expect(code).toBe(4);
    expect(stderr()).not.toMatch(/no responde/u);
  });

  it("--json: a failed single-model run matches tests/fixtures/headless-json-model-failed.jsonl", async () => {
    io.fail = 502;
    expect(await run({ json: true })).toBe(1);
    if (process.env.FREEVIBE_RECORD_FIXTURES === "1") await writeFile(FAILED_FIXTURE, `${io.stdout.join("\n")}\n`);
    expect(normalised(io.stdout)).toBe(normalised((await readFile(FAILED_FIXTURE, "utf8")).trim().split("\n")));
    expect(io.stdout.map((line) => JSON.parse(line) as { type: string }).at(-1)).toMatchObject({ type: "model-failed", model: "alpha/alpha-coder" });
  });

  it("--json: a long 429 on the one model matches tests/fixtures/headless-json-model-busy.jsonl", async () => {
    io.fail = 429;
    expect(await run({ json: true })).toBe(1);
    if (process.env.FREEVIBE_RECORD_FIXTURES === "1") await writeFile(BUSY_FIXTURE, `${io.stdout.join("\n")}\n`);
    expect(normalised(io.stdout)).toBe(normalised((await readFile(BUSY_FIXTURE, "utf8")).trim().split("\n")));
  });

  it("--help says a failing model ends the run with exit 1 unless the model team is on", async () => {
    const { main } = await import("../src/cli.js");
    io.stdout = [];
    expect(await main(["app", "--help", "--lang", "es"])).toBe(0);
    const helpText = io.stdout.join("\n");
    expect(helpText).toMatch(/Equipo de modelos|model team/u);
    expect(helpText).toMatch(/código 1/u);
  });
});
