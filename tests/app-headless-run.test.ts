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

const io = vi.hoisted(() => ({ stdout: [] as string[], stderr: [] as string[], clientsDuringRun: [] as string[][], upstream: "", writeFirst: false }));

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
const { trustProject } = await import("../src/app/app-state.js");
const { sandboxOpenLockFile } = await import("../src/agent/sandbox/manager.js");
const { createSessionStore } = await import("../src/agent/session-store.js");
const { setLang } = await import("../src/lib/lang.js");
const { freevibePaths } = await import("../src/lib/paths.js");
const { processStartedAt } = await import("../src/lib/process-lock.js");
const { liveMarkers, markProject, rootKey } = await import("../src/lib/project-presence.js");
const { chatJson, replyJson, startMockUpstream } = await import("./helpers/fixtures.js");
const { createTempProject } = await import("./helpers/temp-project.js");

const FIXTURE = join(import.meta.dirname, "fixtures", "headless-json-run.jsonl");
const cleanup: Array<() => Promise<void>> = [];
let root: string;
let sleeper: ChildProcess | undefined;

beforeEach(async () => {
  io.stdout = [];
  io.stderr = [];
  io.clientsDuringRun = [];
  io.writeFirst = false;
  setLang("es");
  const project = await createTempProject({ "package.json": "{}" });
  cleanup.push(project.cleanup);
  root = project.root;
  vi.spyOn(process, "cwd").mockReturnValue(root);
  const upstream = await startMockUpstream(async ({ body }, res) => {
    io.clientsDuringRun.push((await liveMarkers()).map((marker) => marker.client));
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
