import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { expect, it } from "vitest";
import { probeSandbox } from "../../src/agent/sandbox/probe.js";

it.skipIf(process.env.FREEVIBE_LIVE_SANDBOX !== "1")("verifies the existing dedicated Freevibe engine", async () => {
  const server = createServer((client) => client.destroy());
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const report = await probeSandbox({ projectRoot: process.cwd(), gatewayPort: (server.address() as AddressInfo).port });
    process.stdout.write(`${JSON.stringify({ ok: report.ok, items: report.items, ...(report.ok ? { tier: report.lease.tier, grade: report.lease.grade } : { failure: report.failure }) })}\n`);
    expect(report.ok).toBe(true);
    if (report.ok) {
      expect(report.lease.tier).toBe("vm-dedicated");
      expect(report.lease.grade).toBe("auto");
      expect(report.items.map(({ id }) => id)).toEqual(Array.from({ length: 14 }, (_, index) => `P${index + 1}`));
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}, 75_000);

it.skipIf(process.env.FREEVIBE_LIVE_SANDBOX !== "1")("runs an offline command in a copy and parks its result", async () => {
  const { randomBytes } = await import("node:crypto");
  const { mkdtemp, readFile, realpath, rm, writeFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { openSandboxSession } = await import("../../src/agent/sandbox/session.js");
  const server = createServer((client) => client.destroy());
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const project = await mkdtemp(join(await realpath(tmpdir()), "freevibe-live-"));
  const id = `e2e-${randomBytes(8).toString("hex")}`;
  try {
    await writeFile(join(project, "message.txt"), "original\n");
    const sandbox = await openSandboxSession({ id, projectRoot: project, gatewayPort: (server.address() as AddressInfo).port });
    if (!sandbox.ok) throw new Error(JSON.stringify(sandbox.failure));
    try {
      const sample = await sandbox.executor.run({
        command: "printf 'copy\\n' >message.txt && cat message.txt", cwd: sandbox.executor.root,
        timeoutMs: 8_000, signal: new AbortController().signal,
      });
      expect(sample).toMatchObject({ kind: "ran", result: { exitCode: 0, output: "copy\n" } });
      expect(await readFile(join(project, "message.txt"), "utf8")).toBe("original\n");
    } finally {
      await sandbox.close();
    }
    expect(await readFile(join(sandbox.paths.parkedWorkspace, "message.txt"), "utf8")).toBe("copy\n");
    await rm(sandbox.paths.stateDir, { recursive: true, force: true });
  } finally {
    await rm(project, { recursive: true, force: true });
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}, 75_000);
