/**
 * S1-R3-03: the real createSandboxExecutor().whileQuiescent wiring, with probe.js's controlForLease
 * replaced by a fake docker. The copy is read only while no command runs, the engine lists no container
 * of this sandbox, and the lease is still active (a lost lease refuses, as quiescent() does).
 */
import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type * as Probe from "../src/agent/sandbox/probe.js";
import type { LostReason, SandboxExecutor, SandboxLease } from "../src/agent/sandbox/types.js";
import { fakeSandboxLease } from "./helpers/fake-sandbox-executor.js";

type Listed = { readonly ok: true; readonly value: readonly { readonly ID: string }[] } | { readonly ok: false; readonly error: { readonly kind: "exit"; readonly code: number; readonly stderr: string } };

interface FakeDocker {
  ps: Listed;
  infoDelayMs: number;
  infoId: string;
  readonly calls: string[];
}

const fake = vi.hoisted(() => ({ control: undefined as unknown }));

vi.mock("../src/agent/sandbox/probe.js", async (original) => ({
  ...(await original<typeof Probe>()),
  controlForLease: () => fake.control,
}));

const QUIET: Listed = { ok: true, value: [] };
let base: string;
let saved: string | undefined;
let docker: FakeDocker;
let lost: LostReason | undefined;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function fakeDocker(): FakeDocker {
  return { ps: QUIET, infoDelayMs: 0, infoId: "fake-engine", calls: [] };
}

function installControl(): SandboxLease {
  const cli = {
    psByLabel: async () => { docker.calls.push("ps"); return docker.ps; },
    info: async () => {
      docker.calls.push("info");
      await sleep(docker.infoDelayMs);
      return { ok: true, value: { ID: docker.infoId } };
    },
    run: async (argv: readonly string[]) => { docker.calls.push(`run ${argv[0] ?? ""}`); return { ok: true, value: "" }; },
  };
  fake.control = { docker: cli, colima: { processStartedAt: async () => "start", readHostAgentPid: async () => 1 }, image: {}, lose: (reason: LostReason) => { lost ??= reason; } };
  return fakeSandboxLease({ tier: "container-shared-vm", grade: "attended" }, () => lost);
}

async function newExecutor(id: string): Promise<SandboxExecutor> {
  const { workspacePaths } = await import("../src/agent/sandbox/workspace/layout.js");
  const { createSandboxExecutor } = await import("../src/agent/sandbox/executor.js");
  const paths = workspacePaths(id);
  await mkdir(paths.workspace, { recursive: true });
  await mkdir(paths.runDir, { recursive: true });
  await writeFile(paths.nonce, "n");
  const project = join(base, `project-${id}`);
  await mkdir(project);
  return createSandboxExecutor({ id, projectRoot: project, lease: installControl() });
}

const work = (label: string, ms = 0, log?: string[]) => async (): Promise<string> => {
  log?.push(`work ${label} starts`);
  await sleep(ms);
  log?.push(`work ${label} ends`);
  return label;
};

beforeAll(async () => {
  saved = process.env.FREEVIBE_HOME;
  base = await realpath(await mkdtemp(join(tmpdir(), "fv-exec-hold-")));
  process.env.FREEVIBE_HOME = join(base, "home");
  const { freevibePaths, freevibeWorkRoot } = await import("../src/lib/paths.js");
  for (const dir of [freevibePaths().home, freevibeWorkRoot(), freevibePaths().sandboxes]) {
    await mkdir(dir, { recursive: true });
    await chmod(dir, 0o700);
  }
});

afterAll(async () => {
  if (saved === undefined) delete process.env.FREEVIBE_HOME;
  else process.env.FREEVIBE_HOME = saved;
  await rm(base, { recursive: true, force: true });
});

beforeEach(() => {
  docker = fakeDocker();
  lost = undefined;
});

// The sandbox runs only on Apple silicon macOS; these probes use POSIX paths, modes or names Windows lacks.
describe.skipIf(process.platform === "win32")("SandboxExecutor.whileQuiescent, real wiring (S1-R3-03)", () => {
  it("runs the work when nothing runs and the engine lists no container", async () => {
    const executor = await newExecutor("sb-hold-quiet");
    expect(await executor.whileQuiescent(work("read"))).toEqual({ ok: true, value: "read" });
  });

  it("refuses when the engine lists a container of this sandbox", async () => {
    const executor = await newExecutor("sb-hold-listed");
    docker.ps = { ok: true, value: [{ ID: "c1" }] };
    expect(await executor.whileQuiescent(work("read"))).toEqual({ ok: false });
  });

  it("refuses when the engine cannot list containers", async () => {
    const executor = await newExecutor("sb-hold-pserror");
    docker.ps = { ok: false, error: { kind: "exit", code: 1, stderr: "" } };
    expect(await executor.whileQuiescent(work("read"))).toEqual({ ok: false });
  });

  it("refuses while run() holds the command lock, without asking the engine", async () => {
    const executor = await newExecutor("sb-hold-running");
    docker.infoDelayMs = 3_000;
    const running = executor.run({ command: "true", cwd: executor.root, timeoutMs: 10_000, signal: new AbortController().signal });
    await sleep(100);
    const before = docker.calls.filter((call) => call === "ps").length;
    expect(await executor.whileQuiescent(work("read"))).toEqual({ ok: false });
    expect(docker.calls.filter((call) => call === "ps").length).toBe(before);
    await running;
  });

  it("a run() asked for during the work starts only after it", async () => {
    const executor = await newExecutor("sb-hold-queued");
    const log: string[] = [];
    const held = executor.whileQuiescent(work("read", 300, log));
    await sleep(50);
    const queued = executor.run({ command: "true", cwd: executor.root, timeoutMs: 10_000, signal: new AbortController().signal });
    const original = docker.calls.push.bind(docker.calls);
    docker.calls.push = (...items: string[]): number => {
      if (items.includes("info")) log.push("command starts");
      return original(...items);
    };
    expect(await held).toEqual({ ok: true, value: "read" });
    await queued;
    expect(log).toEqual(["work read starts", "work read ends", "command starts"]);
  });

  it("refuses once the lease is lost, like quiescent()", async () => {
    const executor = await newExecutor("sb-hold-lost");
    docker.infoId = "E2-other-engine";
    const outcome = await executor.run({ command: "true", cwd: executor.root, timeoutMs: 5_000, signal: new AbortController().signal });
    expect(outcome).toMatchObject({ kind: "refused", failure: { kind: "lost", reason: "engine-changed" } });
    expect(executor.quiescent()).toBe(false);
    expect(await executor.whileQuiescent(work("read"))).toEqual({ ok: false });
  });
});
