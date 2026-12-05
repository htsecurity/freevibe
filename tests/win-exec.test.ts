/**
 * Windows execution (§12.5). Runs on windows-latest in CI only; skipped elsewhere. On the dev Mac
 * these are unverified: the win32 logic is also unit-tested with path.win32 rules in
 * agent-exec-shell.test.ts and agent-exec-kill-tree.test.ts.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHostExecutor } from "../src/agent/exec/host-executor.js";
import { resolveShell, type ShellSpec } from "../src/agent/exec/shell.js";
import type { ExecOutcome, ExecRequest } from "../src/agent/sandbox/types.js";
import { createTempProject, type TempProject } from "./helpers/temp-project.js";

const WINDOWS = process.platform === "win32";
let project: TempProject;

beforeEach(async () => {
  project = await createTempProject({ "a.txt": "x\n" });
});

afterEach(async () => {
  await project.cleanup();
});

const request = (command: string, overrides: Partial<ExecRequest> = {}): ExecRequest => ({
  command,
  cwd: project.root,
  timeoutMs: 30_000,
  signal: new AbortController().signal,
  ...overrides,
});

function output(outcome: ExecOutcome): string {
  if (outcome.kind !== "ran") throw new Error("refused");
  return outcome.result.output;
}

const isGone = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return false;
  } catch {
    return true;
  }
};

describe.skipIf(!WINDOWS)("Windows exec (§12.5)", () => {
  const powershell = (): ShellSpec => {
    const systemRoot = process.env.SystemRoot ?? "C:\\Windows";
    return resolveShell({ override: join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe") });
  };

  it("Git Bash resolution: present on GitHub runners, never System32 or WindowsApps", () => {
    const shell = resolveShell();
    expect(shell.kind).toBe("git-bash");
    expect(shell.path.toLowerCase()).not.toContain("system32");
    expect(shell.path.toLowerCase()).not.toContain("windowsapps");
    expect(existsSync(shell.path)).toBe(true);
  });

  it("PowerShell fallback through the override", () => {
    expect(powershell().kind).toBe("powershell");
  });

  it("-EncodedCommand round trip with accents", async () => {
    const host = await createHostExecutor({ root: project.root, shell: powershell(), providerEnvNames: [], secretValues: [] });
    expect(output(await host.run(request("Write-Output 'ñandú café'"))).trim()).toBe("ñandú café");
  });

  it("Git Bash gets a long command through FREEVIBE_CMD, accents intact", async () => {
    const host = await createHostExecutor({ root: project.root, providerEnvNames: [], secretValues: [] });
    const long = `echo ${"x".repeat(9_000)} > /dev/null; echo 'ñandú'`;
    expect(output(await host.run(request(long))).trim()).toBe("ñandú");
  });

  it("taskkill /T kills a child and its grandchild", async () => {
    const controller = new AbortController();
    const pids: number[] = [];
    const host = await createHostExecutor({ root: project.root, shell: powershell(), providerEnvNames: [], secretValues: [] });
    const script =
      "$p = Start-Process -FilePath node -ArgumentList '-e','setInterval(()=>{},1e3)' -NoNewWindow -PassThru; " +
      "Write-Output $PID; Write-Output $p.Id; Start-Sleep -Seconds 30";
    const outcome = await host.run(
      request(script, {
        signal: controller.signal,
        onOutputLine: (line) => {
          if (!/^\d+$/.test(line.trim())) return;
          pids.push(Number(line.trim()));
          if (pids.length === 2) controller.abort();
        },
      }),
    );
    expect(outcome.kind).toBe("ran");
    expect(pids).toHaveLength(2);
    const until = Date.now() + 5_000;
    while (Date.now() < until && !pids.every(isGone)) await new Promise((resolve) => setTimeout(resolve, 100));
    expect(pids.every(isGone)).toBe(true);
  });
});
