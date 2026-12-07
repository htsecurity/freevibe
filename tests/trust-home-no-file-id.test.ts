/**
 * A volume with no file ids (every stat says ino 0; review W4, 2026-12-07). confine's sameFile never
 * calls two such folders the same (fail closed), so trust.ts must not rely on it alone to see that the
 * project is the home folder: a home folder on such a volume would skip the home prompt (fail open).
 * The home check compares native realpaths first. Stats are made ino 0 through a node:fs/promises mock,
 * and the home folder is a temp folder through a node:os mock.
 */
import type * as FsPromises from "node:fs/promises";
import type * as Os from "node:os";
import { mkdtemp, mkdir, realpath, rm } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const hooks = vi.hoisted(() => ({
  /** Every stat says ino 0, as on a volume with no file ids. */
  zeroIno: false,
  /** What homedir() returns in this file. */
  home: "",
  withZeroIno: <T extends object>(info: T): T => Object.assign(Object.create(Object.getPrototypeOf(info) as object) as T, info, { ino: 0n }),
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>();
  const stat = (async (...args: Parameters<typeof actual.stat>) => {
    const info = await actual.stat(...args);
    return hooks.zeroIno ? hooks.withZeroIno(info) : info;
  }) as typeof actual.stat;
  return { ...actual, stat, default: { ...actual, stat } };
});

vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof Os>();
  const homedir = (): string => (hooks.home === "" ? actual.homedir() : hooks.home);
  return { ...actual, homedir, default: { ...actual, homedir } };
});

const { tmpdir } = await import("node:os");
const { sameFile } = await import("../src/agent/fs/confine.js");
const { inspectFolder } = await import("../src/app/trust.js");

let base: string;

beforeEach(async () => {
  base = await realpath(await mkdtemp(path.join(tmpdir(), "fv-no-file-id-")));
  hooks.home = path.join(base, "home");
  await mkdir(path.join(hooks.home, "proj"), { recursive: true });
  vi.stubEnv("FREEVIBE_HOME", path.join(base, "profile"));
});

afterEach(async () => {
  hooks.zeroIno = false;
  hooks.home = "";
  vi.unstubAllEnvs();
  await rm(base, { recursive: true, force: true });
});

describe("sameFile on a volume with no file ids", () => {
  it("calls two different folders different, though both report ino 0 on one device", async () => {
    hooks.zeroIno = true;
    expect(await sameFile(hooks.home, path.join(hooks.home, "proj"))).toBe(false);
  });

  it("does not even call one folder itself the same (nothing shows it): fail closed", async () => {
    hooks.zeroIno = true;
    expect(await sameFile(hooks.home, hooks.home)).toBe(false);
  });

  it("still uses dev/ino where the volume has file ids (control)", async () => {
    expect(await sameFile(hooks.home, hooks.home)).toBe(true);
    expect(await sameFile(hooks.home, path.join(hooks.home, "proj"))).toBe(false);
  });
});

describe("the home prompt on a volume with no file ids", () => {
  it("still sees that the project is the home folder", async () => {
    hooks.zeroIno = true;
    expect(await inspectFolder(hooks.home)).toMatchObject({ kind: "home" });
  });

  it("does not take a folder inside home for home", async () => {
    hooks.zeroIno = true;
    expect(await inspectFolder(path.join(hooks.home, "proj"))).toMatchObject({ kind: "normal" });
  });

  it("sees home where the volume has file ids (control)", async () => {
    expect(await inspectFolder(hooks.home)).toMatchObject({ kind: "home" });
  });
});
