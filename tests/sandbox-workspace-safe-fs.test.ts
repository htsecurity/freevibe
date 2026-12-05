import { lstat, mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { safeReadFile, safeUnlink, safeWriteFile } from "../src/agent/sandbox/workspace/safe-fs.js";

const quiescent = () => true;
let root: string;

beforeEach(async () => { root = await mkdtemp(join(tmpdir(), "fv-safe-fs-")); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

describe("sandbox workspace file access", () => {
  it("reads a bounded regular file and replaces it atomically at a private mode", async () => {
    await writeFile(join(root, "file"), "first");
    const before = await lstat(join(root, "file"));
    await expect(safeReadFile(root, "file", { quiescent, maxBytes: 4 })).rejects.toThrow();
    await expect(safeReadFile(root, "file", { quiescent, maxBytes: 5 })).resolves.toEqual(Buffer.from("first"));
    await safeWriteFile(root, "file", "second", { quiescent });
    const after = await lstat(join(root, "file"));
    expect(after.ino).not.toBe(before.ino);
    if (process.platform !== "win32") expect(after.mode & 0o777).toBe(0o600);
    expect(await readFile(join(root, "file"), "utf8")).toBe("second");
  });

  it("requires quiescence for all host access", async () => {
    await writeFile(join(root, "file"), "first");
    const active = { quiescent: () => false };
    await expect(safeReadFile(root, "file", { ...active, maxBytes: 5 })).rejects.toThrow(/quiescent/);
    await expect(safeWriteFile(root, "file", "second", active)).rejects.toThrow(/quiescent/);
    await expect(safeUnlink(root, "file", active)).rejects.toThrow(/quiescent/);
    expect(await readFile(join(root, "file"), "utf8")).toBe("first");
  });

  it.skipIf(process.platform === "win32")("refuses symlink reads and writes and unlinks only the directory entry", async () => {
    await mkdir(join(root, "dir"));
    await writeFile(join(root, "dir", "file"), "original");
    await symlink("dir/file", join(root, "file"));
    await symlink("dir", join(root, "alias"));
    await expect(safeReadFile(root, "file", { quiescent, maxBytes: 8 })).rejects.toThrow();
    await expect(safeWriteFile(root, "file", "new", { quiescent })).rejects.toThrow();
    await expect(safeReadFile(root, "alias/file", { quiescent, maxBytes: 8 })).rejects.toThrow();
    await expect(safeWriteFile(root, "../file", "new", { quiescent })).rejects.toThrow();
    await safeUnlink(root, "file", { quiescent });
    expect(await readFile(join(root, "dir", "file"), "utf8")).toBe("original");
    await expect(lstat(join(root, "file"))).rejects.toMatchObject({ code: "ENOENT" });
  });
});
