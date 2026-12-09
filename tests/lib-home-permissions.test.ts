/**
 * F18 (web spec §10.1, Q10): `serve` and `start` re-tighten the freevibe home: the folder and each entry in
 * it lose every group and other permission bit (0755 → 0700, 0644 → 0600; a 0400 file stays 0400).
 * Links are left alone and reported; entries owned by someone else are not touched. app-mint.json
 * readers apply the lock-file checks (owner, 0600, one link, no link) and ignore a record whose pid is
 * gone.
 */
import { chmod, link, lstat, mkdir, mkdtemp, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readAppMint } from "../src/lib/app-mint.js";
import { tightenHome } from "../src/lib/home-permissions.js";

const mode = async (path: string): Promise<number> => (await lstat(path)).mode & 0o777;

let base: string;
let home: string;

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), "fv-home-perm-"));
  home = join(base, "home");
  await mkdir(home, { mode: 0o755 });
  await chmod(home, 0o755);
});

afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

describe.runIf(process.platform !== "win32")("tightenHome (F18)", () => {
  it("clears group and other bits on the home and each entry, and leaves links and deeper files alone", async () => {
    await writeFile(join(home, "config.json"), "{}", { mode: 0o644 });
    await chmod(join(home, "config.json"), 0o644);
    await writeFile(join(home, "readonly.txt"), "x", { mode: 0o400 });
    await mkdir(join(home, "sessions"), { mode: 0o755 });
    await chmod(join(home, "sessions"), 0o755);
    await writeFile(join(home, "sessions", "deep.jsonl"), "{}", { mode: 0o644 });
    await chmod(join(home, "sessions", "deep.jsonl"), 0o644);
    const outside = join(base, "outside.txt");
    await writeFile(outside, "x", { mode: 0o644 });
    await chmod(outside, 0o644);
    await symlink(outside, join(home, "link.txt"));

    const report = await tightenHome(home);

    expect(await mode(home)).toBe(0o700);
    expect(await mode(join(home, "config.json"))).toBe(0o600);
    expect(await mode(join(home, "readonly.txt"))).toBe(0o400);
    expect(await mode(join(home, "sessions"))).toBe(0o700);
    expect(await mode(join(home, "sessions", "deep.jsonl"))).toBe(0o644);
    expect((await stat(outside)).mode & 0o777).toBe(0o644);
    expect(report.links).toEqual([join(home, "link.txt")]);
    expect([...report.tightened].sort()).toEqual([home, join(home, "config.json"), join(home, "sessions")].sort());
  });

  it("does nothing to a home that is a link, and reports it", async () => {
    const real = join(base, "real");
    await mkdir(real, { mode: 0o755 });
    await chmod(real, 0o755);
    const linked = join(base, "linked");
    await symlink(real, linked);
    const report = await tightenHome(linked);
    expect(report.links).toEqual([linked]);
    expect(await mode(real)).toBe(0o755);
  });

  it("is a no-op for a missing home", async () => {
    expect(await tightenHome(join(base, "missing"))).toEqual({ tightened: [], links: [] });
  });
});

describe.runIf(process.platform !== "win32")("readAppMint (F18)", () => {
  const record = (pid: number) => ({ pid, port: 4141, instanceId: "a".repeat(32), appOrigin: "http://127.0.0.1:4141", mintSecret: "s".repeat(43) });

  it("reads a private record of a live process", async () => {
    const file = join(home, "app-mint.json");
    await writeFile(file, JSON.stringify(record(process.pid)), { mode: 0o600 });
    expect(await readAppMint(file)).toEqual(record(process.pid));
  });

  it("ignores a file other users can read, a link, a hard-linked file, a bad record, or a dead pid", async () => {
    const file = join(home, "app-mint.json");
    await writeFile(file, JSON.stringify(record(process.pid)), { mode: 0o600 });
    await chmod(file, 0o644);
    expect(await readAppMint(file)).toBeUndefined();
    await chmod(file, 0o600);

    const linked = join(home, "linked.json");
    await symlink(file, linked);
    expect(await readAppMint(linked)).toBeUndefined();

    const hard = join(home, "hard.json");
    await link(file, hard);
    expect(await readAppMint(file)).toBeUndefined();
    await rm(hard);

    await writeFile(file, JSON.stringify({ ...record(process.pid), appOrigin: "http://localhost:4141" }), { mode: 0o600 });
    expect(await readAppMint(file)).toBeUndefined();

    await writeFile(file, JSON.stringify(record(2 ** 22 + 12_345)), { mode: 0o600 });
    expect(await readAppMint(file)).toBeUndefined();
    expect(await readAppMint(join(home, "missing.json"))).toBeUndefined();
  });
});
