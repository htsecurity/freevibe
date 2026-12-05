/**
 * run.ts details that HostExecutor does not expose: the stream cap, a shell that cannot start and the
 * exit-time kill. Behaviour tests go through HostExecutor (agent-exec-host-executor.test.ts).
 */
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import { buildChildEnv } from "../src/agent/exec/child-env.js";
import { MAX_OUTPUT_BYTES, killRunningCommands, runProcess, type RunProcessRequest } from "../src/agent/exec/run.js";
import { resolveShell } from "../src/agent/exec/shell.js";

const POSIX = process.platform !== "win32";

const base = (command: string, overrides: Partial<RunProcessRequest> = {}): RunProcessRequest => ({
  command,
  cwd: tmpdir(),
  timeoutMs: 10_000,
  signal: new AbortController().signal,
  shell: resolveShell(),
  env: buildChildEnv({ base: process.env, providerEnvNames: [], secretValues: [] }),
  ...overrides,
});

describe.skipIf(!POSIX)("run.ts", () => {
  it("the stream cap keeps the head and the tail and counts what it dropped", async () => {
    const result = await runProcess(base("head -c 5000 /dev/zero | tr '\\0' a; printf END", { maxOutputBytes: 1_000 }));
    expect(result.droppedBytes).toBe(5003 - 1_000);
    expect(result.output.startsWith("a".repeat(100))).toBe(true);
    expect(result.output.endsWith("END")).toBe(true);
    expect(result.output).toContain("bytes dropped");
    expect(MAX_OUTPUT_BYTES).toBe(50 * 1024 * 1024);
  });

  it("keeps UTF-8 split across chunks", async () => {
    const result = await runProcess(base(`node -e "process.stdout.write(Buffer.from('ñ')[0] ? Buffer.from([0xc3]) : ''); setTimeout(()=>process.stdout.write(Buffer.from([0xb1])), 50)"`));
    expect(result.output).toBe("ñ");
  });

  it("a shell that cannot start returns a result, never throws", async () => {
    const result = await runProcess(base("echo hi", { shell: { kind: "bash", path: "/nope/bash", label: "bash" } }));
    expect(result.exitCode).toBeNull();
    expect(result.output).toMatch(/Could not start the command/);
  });

  it("killRunningCommands kills every running command group at once (app exit)", async () => {
    let pid = 0;
    const pending = runProcess(
      base("echo $$; sleep 30", {
        onOutputLine: (line) => {
          pid = Number(line);
          killRunningCommands();
        },
      }),
    );
    const result = await pending;
    expect(result.exitCode).toBeNull();
    expect(pid).toBeGreaterThan(0);
  });
});
