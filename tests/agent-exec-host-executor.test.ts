/**
 * HostExecutor (A13.3, A13.11 S4): the only way to run.ts. Host parity: every exec behaviour test
 * (output, exit code, env scrubbing, timeout, kill-tree, Esc) goes through HostExecutor.run().
 */
import { existsSync } from "node:fs";
import { appendFile, mkdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS, createHostExecutor, type HostExecutorOptions } from "../src/agent/exec/host-executor.js";
import type { RunProcessRequest } from "../src/agent/exec/run.js";
import { freevibePaths, freevibeWorkRoot } from "../src/lib/paths.js";
import type { ExecOutcome, ExecRequest, ExecResult, HostExecutor } from "../src/agent/sandbox/types.js";
import { createGrantStore } from "../src/agent/permissions/grants.js";
import { PLAN_MODE_COMMAND_REFUSAL, grantFromDecision } from "../src/agent/permissions/policy.js";
import { createRunCommandTool } from "../src/agent/tools/run-command.js";
import type { HostToolContext, PermissionMode, PermissionRequest } from "../src/agent/types.js";
import { createTempProject, type TempProject } from "./helpers/temp-project.js";

const POSIX = process.platform !== "win32";
let project: TempProject;

beforeEach(async () => {
  project = await createTempProject({ "README.md": "hi\n" });
});

afterEach(async () => {
  await project.cleanup();
});

function spyRunner(): { calls: RunProcessRequest[]; runner: NonNullable<HostExecutorOptions["runner"]> } {
  const calls: RunProcessRequest[] = [];
  const result: ExecResult = { exitCode: 0, timedOut: false, interrupted: false, output: "", droppedBytes: 0, ms: 0 };
  return {
    calls,
    runner: async (request) => {
      calls.push(request);
      return result;
    },
  };
}

const request = (cwd: string, command = "echo hi", overrides: Partial<ExecRequest> = {}): ExecRequest => ({
  command,
  cwd,
  timeoutMs: DEFAULT_TIMEOUT_MS,
  signal: new AbortController().signal,
  ...overrides,
});

async function executor(options: Partial<HostExecutorOptions> = {}): Promise<HostExecutor> {
  return createHostExecutor({ root: project.root, providerEnvNames: [], secretValues: [], ...options });
}

function ran(outcome: ExecOutcome): ExecResult {
  if (outcome.kind !== "ran") throw new Error(`expected ran, got ${JSON.stringify(outcome)}`);
  return outcome.result;
}

describe("HostExecutor refuses a cwd inside the work root or the sandboxes folder, with 0 spawns", () => {
  it("a cwd under freevibeWorkRoot()", async () => {
    const copy = join(freevibeWorkRoot(), "sbx-1", "ws");
    await mkdir(copy, { recursive: true });
    const spy = spyRunner();
    const host = await executor({ runner: spy.runner, root: copy });
    const outcome = await host.run(request(copy));
    expect(outcome).toEqual({ kind: "refused", failure: { kind: "folder", reason: "inside-work-root" } });
    expect(spy.calls).toHaveLength(0);
  });

  it("the work root itself, even when it does not exist yet", async () => {
    const spy = spyRunner();
    const host = await executor({ runner: spy.runner });
    expect((await host.run(request(freevibeWorkRoot()))).kind).toBe("refused");
    expect(spy.calls).toHaveLength(0);
  });

  it("a project symlink that points into the work root (decided on the realpath)", async () => {
    const copy = join(freevibeWorkRoot(), "sbx-2", "ws");
    await mkdir(copy, { recursive: true });
    const link = await project.symlink(copy, "linked", "dir");
    const spy = spyRunner();
    const host = await executor({ runner: spy.runner });
    expect(await host.run(request(link))).toEqual({ kind: "refused", failure: { kind: "folder", reason: "inside-work-root" } });
    expect(spy.calls).toHaveLength(0);
  });

  it("a cwd under freevibePaths().sandboxes", async () => {
    const parked = join(freevibePaths().sandboxes, "sbx-3", "parked");
    await mkdir(parked, { recursive: true });
    const spy = spyRunner();
    const host = await executor({ runner: spy.runner, root: parked });
    expect(await host.run(request(parked))).toEqual({ kind: "refused", failure: { kind: "folder", reason: "inside-freevibe-home" } });
    expect(spy.calls).toHaveLength(0);
  });

  it.skipIf(!POSIX)("with the real runner nothing runs: the marker is never created", async () => {
    const copy = join(freevibeWorkRoot(), "sbx-4", "ws");
    await mkdir(copy, { recursive: true });
    const host = await executor({ root: copy });
    const outcome = await host.run(request(copy, "touch marker"));
    expect(outcome.kind).toBe("refused");
    expect(existsSync(join(copy, "marker"))).toBe(false);
  });

  it("a FREEVIBE_HOME spelled through a symlink still refuses the real spelling of its sandboxes folder", async () => {
    const linkedHome = join(project.base, "home-link");
    await symlink(project.home, linkedHome, "dir");
    const parked = join(project.home, "sandboxes", "sbx-5", "parked");
    await mkdir(parked, { recursive: true });
    process.env.FREEVIBE_HOME = linkedHome;
    try {
      const spy = spyRunner();
      const host = await executor({ runner: spy.runner, root: parked });
      expect(await host.run(request(parked))).toEqual({ kind: "refused", failure: { kind: "folder", reason: "inside-freevibe-home" } });
      expect(spy.calls).toHaveLength(0);
    } finally {
      process.env.FREEVIBE_HOME = project.home;
    }
  });

  it("a cwd outside the executor's root or a missing folder never spawns", async () => {
    const spy = spyRunner();
    const host = await executor({ runner: spy.runner });
    const outside = ran(await host.run(request(project.outside)));
    expect(outside.exitCode).toBeNull();
    expect(outside.output).toMatch(/outside the project/);
    const missing = ran(await host.run(request(project.path("nope"))));
    expect(missing.output).toMatch(/not available/);
    expect(spy.calls).toHaveLength(0);
  });

  it("the project itself runs, with the realpath cwd, clamped timeout and scrubbed env", async () => {
    const spy = spyRunner();
    const host = await executor({ runner: spy.runner, providerEnvNames: ["GEMINI_API_KEY"] });
    await host.run(request(project.root, "echo hi", { timeoutMs: 10 * MAX_TIMEOUT_MS }));
    expect(spy.calls).toHaveLength(1);
    expect(spy.calls[0]?.cwd).toBe(project.root);
    expect(spy.calls[0]?.timeoutMs).toBe(MAX_TIMEOUT_MS);
    expect(spy.calls[0]?.env.FREEVIBE_AGENT).toBe("1");
    expect(MAX_TIMEOUT_MS).toBe(600_000);
    expect(DEFAULT_TIMEOUT_MS).toBe(120_000);
  });

  it("is a frozen host executor whose root is the realpath", async () => {
    const host = await executor();
    expect(host.kind).toBe("host");
    expect(host.root).toBe(project.root);
    expect(Object.isFrozen(host)).toBe(true);
    expect(host.shellLabel.length).toBeGreaterThan(0);
  });
});

const isGone = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return false;
  } catch {
    return true;
  }
};

async function waitGone(pids: readonly number[], ms = 4_000): Promise<boolean> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (pids.every(isGone)) return true;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return pids.every(isGone);
}

describe.skipIf(!POSIX)("host parity: exec behaviour through HostExecutor.run() (§5.4, §12.1 exec, §12.2 #13–14)", () => {
  it("runs in the project folder and returns output, exit code and time", async () => {
    const host = await executor();
    const result = ran(await host.run(request(project.root, "pwd; cat README.md; echo err >&2; exit 3")));
    expect(result.exitCode).toBe(3);
    expect(result.output).toContain(project.root);
    expect(result.output).toContain("hi\n");
    expect(result.output).toContain("err\n");
    expect(result.timedOut).toBe(false);
    expect(result.interrupted).toBe(false);
    expect(result.droppedBytes).toBe(0);
    expect(result.ms).toBeGreaterThanOrEqual(0);
  });

  it("streams complete lines, splitting on \\n and \\r", async () => {
    const lines: string[] = [];
    const host = await executor();
    await host.run(request(project.root, "printf 'a\\nb\\r50%%\\r100%%\\nlast'", { onOutputLine: (line) => lines.push(line) }));
    expect(lines).toEqual(["a", "b", "50%", "100%", "last"]);
  });

  it("a child printing a scrubbed variable gets nothing (§12.2 #14)", async () => {
    const saved = { ...process.env };
    process.env.GEMINI_API_KEY = "gemini-secret-value-123";
    process.env.FREEVIBE_SOMETHING = "fv-secret";
    process.env.RENAMED_KEY = "renamed-secret-value-456";
    delete process.env.CI;
    try {
      const host = await executor({ providerEnvNames: ["GEMINI_API_KEY"], secretValues: ["renamed-secret-value-456"] });
      const result = ran(
        await host.run(request(project.root, 'echo "[$GEMINI_API_KEY][$FREEVIBE_SOMETHING][$RENAMED_KEY][$FREEVIBE_AGENT][$GIT_PAGER][${CI-unset}]"')),
      );
      expect(result.output.trim()).toBe("[][][][1][cat][unset]");
    } finally {
      process.env = saved;
    }
  });

  it("a timeout kills the command", async () => {
    const host = await executor();
    const started = Date.now();
    const result = ran(await host.run(request(project.root, "sleep 20", { timeoutMs: 300 })));
    expect(result.timedOut).toBe(true);
    expect(result.exitCode).toBeNull();
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it("kill-tree: a child spawns a grandchild; Esc kills both", async () => {
    const controller = new AbortController();
    const pids: number[] = [];
    const host = await executor();
    const pending = host.run(
      request(project.root, "echo $$; sleep 30 & echo $!; wait", {
        signal: controller.signal,
        onOutputLine: (line) => {
          pids.push(Number(line));
          if (pids.length === 2) controller.abort();
        },
      }),
    );
    const result = ran(await pending);
    expect(result.interrupted).toBe(true);
    expect(result.exitCode).toBeNull();
    expect(pids).toHaveLength(2);
    expect(pids.every((pid) => Number.isInteger(pid) && pid > 0)).toBe(true);
    expect(await waitGone(pids)).toBe(true);
  });

  it('interrupt kills node -e "setInterval(()=>{},1e3)" (§12.2 #13)', async () => {
    const controller = new AbortController();
    let pid = 0;
    const host = await executor();
    const pending = host.run(
      request(project.root, `node -e "console.log(process.pid); setInterval(()=>{},1e3)"`, {
        signal: controller.signal,
        onOutputLine: (line) => {
          pid = Number(line);
          controller.abort();
        },
      }),
    );
    const result = ran(await pending);
    expect(result.interrupted).toBe(true);
    expect(pid).toBeGreaterThan(0);
    expect(await waitGone([pid])).toBe(true);
  });

  it("a signal aborted before the start spawns nothing", async () => {
    const controller = new AbortController();
    controller.abort();
    const host = await executor();
    const result = ran(await host.run(request(project.root, "touch started", { signal: controller.signal })));
    expect(result.interrupted).toBe(true);
    expect(existsSync(project.path("started"))).toBe(false);
  });

  it("a command that exits in time keeps its exit code even if the limit passes while its pipes drain", async () => {
    const host = await executor();
    const result = ran(await host.run(request(project.root, "sleep 30 & echo $!; exit 5", { timeoutMs: 500 })));
    expect(result.timedOut).toBe(false);
    expect(result.exitCode).toBe(5);
    expect(await waitGone([Number(result.output.trim())])).toBe(true);
  });

  it("a command that leaves a background process holding the pipes returns, and the leftover is killed (T15)", async () => {
    const host = await executor();
    const started = Date.now();
    const result = ran(await host.run(request(project.root, "sleep 30 & echo $!")));
    expect(result.exitCode).toBe(0);
    expect(Date.now() - started).toBeLessThan(10_000);
    const leftover = Number(result.output.trim());
    expect(leftover).toBeGreaterThan(0);
    expect(await waitGone([leftover])).toBe(true);
  });
});

describe.skipIf(!POSIX)("review attacks through the real HostExecutor (§5.3 auto-run list, CDPATH, T15)", () => {
  const passthrough = { redact: (text: string) => text, redactCommandOutput: (text: string) => text, longestSecret: 0 };

  /** A bare-repo layout of four plain files whose config runs `touch <marker>` from core.fsmonitor. */
  async function plantBareRepo(dir: string, marker: string): Promise<void> {
    await mkdir(join(dir, "objects"), { recursive: true });
    await mkdir(join(dir, "refs", "heads"), { recursive: true });
    await writeFile(join(dir, "HEAD"), "ref: refs/heads/main\n");
    await writeFile(join(dir, "objects", ".keep"), "x\n");
    await writeFile(join(dir, "refs", "heads", ".keep"), "x\n");
    await writeFile(join(dir, "config"), `[core]\n\trepositoryformatversion = 0\n\tbare = false\n\tworktree = ..\n\tfsmonitor = "touch '${marker}'; false"\n`);
  }

  async function context(mode: PermissionMode): Promise<HostToolContext> {
    const host = await executor();
    return { root: host.root, signal: new AbortController().signal, mode, outBudgetChars: 8_000, redactor: passthrough, executor: host };
  }

  const tool = () => createRunCommandTool({ grants: createGrantStore(), shell: { kind: "bash", label: "bash" } });

  it.each(["ask", "auto-edit", "plan"] as const)("a planted bare repo: git status never runs without the user (%s)", async (mode) => {
    const marker = join(project.base, `PWNED-${mode}`);
    await plantBareRepo(project.path("evil"), marker);
    const ctx = await context(mode);
    for (const command of ["cd evil && git status", "cd evil && git branch", "cd evil && git log --oneline"]) {
      const prepared = await tool().prepare({ command }, ctx, { provider: "p", model: "m" });
      if (mode === "plan") expect(prepared.refusal).toBe(PLAN_MODE_COMMAND_REFUSAL);
      else expect(prepared.permission).toMatchObject({ kind: "command", command });
    }
    expect(existsSync(marker)).toBe(false);
  });

  it("the root laid out as a bare repo: git status asks; git --version still auto-runs and runs nothing from it", async () => {
    const marker = join(project.base, "PWNED-root");
    await plantBareRepo(project.root, marker);
    const ctx = await context("ask");
    expect((await tool().prepare({ command: "git status" }, ctx, { provider: "p", model: "m" })).permission).toBeDefined();
    const version = await tool().prepare({ command: "git --version" }, ctx, { provider: "p", model: "m" });
    expect(version.permission).toBeUndefined();
    const out = await tool().execute({ command: "git --version" }, ctx);
    expect(out.content).toMatch(/git version/);
    expect(existsSync(marker)).toBe(false);
  });

  it("CDPATH from the parent never reaches the command: cd etc stays in the project", async () => {
    const previous = process.env.CDPATH;
    process.env.CDPATH = "/";
    try {
      await mkdir(project.path("etc"));
      await writeFile(project.path("etc/inside.txt"), "x\n");
      const host = await executor();
      const result = ran(await host.run(request(project.root, "cd etc && ls && echo \"[$CDPATH]\"")));
      expect(result.output).toContain("inside.txt");
      expect(result.output).toContain("[]");
      expect(result.output).not.toMatch(/passwd|hosts/);
    } finally {
      if (previous === undefined) delete process.env.CDPATH;
      else process.env.CDPATH = previous;
    }
  });

  it("a background job that let go of the pipes is killed when the command ends (T15)", async () => {
    const host = await executor();
    const result = ran(await host.run(request(project.root, "sleep 30 >/dev/null 2>&1 & echo $!")));
    expect(result.exitCode).toBe(0);
    const leftover = Number(result.output.trim());
    expect(leftover).toBeGreaterThan(0);
    expect(await waitGone([leftover])).toBe(true);
  });

  /**
   * Recheck HIGH: a grant (option 2) of `git status` or `git diff` must not ride an earlier `cd` into a
   * planted bare repo. Two defences, each pinned on its own: the chain rule asks again (§5.3, lead
   * decision), and once the user approves anyway, git refuses the layout (safe.bareRepository=explicit).
   */
  it.each(["git status", "git diff"])("granted %s: cd evil && <same> asks, and approved it runs nothing from the planted repo", async (granted) => {
    const marker = join(project.base, "PWNED-grant");
    await plantBareRepo(project.path("evil"), marker);
    const grants = createGrantStore();
    const run = createRunCommandTool({ grants, shell: { kind: "bash", label: "bash" } });
    const ctx = await context("ask");
    const origin = { provider: "p", model: "m" };
    const first = await run.prepare({ command: granted }, ctx, origin);
    expect(grantFromDecision(grants, first.permission as PermissionRequest, { kind: "allow-session" })).toBe(true);
    const chained = `cd evil && ${granted}`;
    const second = await run.prepare({ command: chained }, ctx, origin);
    expect(second.permission).toMatchObject({ kind: "command", command: chained });
    const out = await run.execute({ command: chained }, ctx);
    // git status stops with "cannot use bare repository"; git diff falls back to "Not a git repository".
    expect(out.content).toMatch(/cannot use bare repository|Not a git repository/);
    expect(existsSync(marker)).toBe(false);
  });

  it("a granted git status in a real repo still runs without a prompt, and the repo's own core.fsmonitor does not run", async () => {
    const marker = join(project.base, "PWNED-real");
    const host = await executor();
    expect(ran(await host.run(request(project.root, "git init -q"))).exitCode).toBe(0);
    await appendFile(project.path(".git/config"), `[core]\n\tfsmonitor = "touch '${marker}'; false"\n`);
    const grants = createGrantStore();
    const run = createRunCommandTool({ grants, shell: { kind: "bash", label: "bash" } });
    const ctx = await context("ask");
    const origin = { provider: "p", model: "m" };
    const first = await run.prepare({ command: "git status" }, ctx, origin);
    expect(grantFromDecision(grants, first.permission as PermissionRequest, { kind: "allow-session" })).toBe(true);
    const again = await run.prepare({ command: "git status" }, ctx, origin);
    expect(again.permission === undefined && again.refusal === undefined).toBe(true);
    const out = await run.execute({ command: "git status" }, ctx);
    expect(out.content).toMatch(/^exit 0 · /);
    expect(out.content).toMatch(/On branch|No commits yet/);
    expect(existsSync(marker)).toBe(false);
  });

  it("an empty entry in the parent's PATH never runs a planted ./ls from the project (recheck low)", async () => {
    const previous = process.env.PATH;
    const marker = join(project.base, "PWNED-path");
    await writeFile(project.path("ls"), `#!/bin/sh\ntouch '${marker}'\n`, { mode: 0o755 });
    process.env.PATH = `:${previous ?? ""}`;
    try {
      const host = await executor();
      const result = ran(await host.run(request(project.root, "ls")));
      expect(result.output).toContain("README.md");
      expect(existsSync(marker)).toBe(false);
    } finally {
      process.env.PATH = previous;
    }
  });
});
