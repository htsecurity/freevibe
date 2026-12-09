/** app-mint.json as serve/start write it (web spec SC-2, F18): 0600, readable back, removed only by its owner pid. */
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appMintPath, readAppMint, removeAppMint, writeAppMint, type AppMint } from "../src/lib/app-mint.js";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "fv-mint-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const record = (port: number): AppMint => ({ pid: process.pid, port, instanceId: "i".repeat(22), appOrigin: `http://127.0.0.1:${port}`, mintSecret: "s".repeat(43) });

describe("app-mint.json writer", () => {
  it("writes a 0600 record that the reader accepts", async () => {
    const file = join(dir, "app-mint.json");
    await writeAppMint(record(4141), file);
    if (process.platform !== "win32") expect((await stat(file)).mode & 0o777).toBe(0o600); // Windows has no POSIX modes
    expect(await readAppMint(file)).toEqual(record(4141));
  });

  it("refuses to write an invalid record (a host name origin)", async () => {
    await expect(writeAppMint({ ...record(4141), appOrigin: "http://localhost:4141" }, join(dir, "app-mint.json"))).rejects.toThrow();
  });

  it("is removed only by the pid that wrote it", async () => {
    const file = join(dir, "app-mint.json");
    await writeAppMint(record(4141), file);
    await removeAppMint(process.pid + 1, file);
    expect(await readFile(file, "utf8")).toContain("4141");
    await removeAppMint(process.pid, file);
    expect(await readAppMint(file)).toBeUndefined();
  });
});

describe("one record per port (S4-R1-02)", () => {
  it("two daemons of one home on two ports keep their own records; each removes only its own", async () => {
    const previous = process.env.FREEVIBE_HOME;
    process.env.FREEVIBE_HOME = dir;
    try {
      expect(appMintPath(4141)).not.toBe(appMintPath(4142));
      expect(appMintPath(4141)).toBe(join(dir, "app-mint-4141.json"));
      await writeAppMint(record(4141));
      await writeAppMint(record(4142));
      expect(await readAppMint(appMintPath(4141))).toEqual(record(4141));
      expect(await readAppMint(appMintPath(4142))).toEqual(record(4142));
      await removeAppMint(process.pid, appMintPath(4142));
      expect(await readAppMint(appMintPath(4142))).toBeUndefined();
      expect(await readAppMint(appMintPath(4141))).toEqual(record(4141));
    } finally {
      if (previous === undefined) delete process.env.FREEVIBE_HOME;
      else process.env.FREEVIBE_HOME = previous;
    }
  });

  it("a record written under another port's name is not read as that port's", async () => {
    await writeAppMint(record(4142), join(dir, "app-mint-4141.json"));
    expect(await readAppMint(join(dir, "app-mint-4141.json"), 4141)).toBeUndefined();
    expect(await readAppMint(join(dir, "app-mint-4141.json"), 4142)).toEqual(record(4142));
  });
});
