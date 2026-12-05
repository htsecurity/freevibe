import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readDaemonInfo } from "../src/commands/gateway.js";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "freevibe-daemon-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("readDaemonInfo", () => {
  it("reads the pid and the port the background gateway listens on", async () => {
    await writeFile(join(dir, "gateway.pid"), '{"pid":4321,"port":4198}\n');
    expect(await readDaemonInfo(join(dir, "gateway.pid"))).toEqual({ pid: 4321, port: 4198 });
  });

  it("still understands the bare pid older versions wrote", async () => {
    await writeFile(join(dir, "gateway.pid"), "4321\n");
    const info = await readDaemonInfo(join(dir, "gateway.pid"));
    expect(info?.pid).toBe(4321);
    expect(Number.isNaN(info?.port)).toBe(true);
  });

  it("returns nothing when there is no background gateway", async () => {
    expect(await readDaemonInfo(join(dir, "missing.pid"))).toBeUndefined();
  });
});
