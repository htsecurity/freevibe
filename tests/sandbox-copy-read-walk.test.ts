/**
 * S1-R2-01: a copy folder swapped for a link to a host folder *between two lstat calls of the walk*
 * (after `copy/d` was lstat'ed as a folder, before `copy/d/notes.txt` is). The open then lands on the host
 * file and its dev/ino equal the walk's last lstat, so the handle check alone passes. The read re-walks
 * after the open and refuses when any component is no longer the one first walked.
 *
 * The swap runs from an lstat seam (node:fs/promises is wrapped for this file only), the way the review's
 * loader-hook probe did on the real dist.
 */
import { mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type * as FsPromises from "node:fs/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const seam = vi.hoisted(() => ({ afterLstat: undefined as ((file: string) => Promise<void>) | undefined }));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>();
  const lstat = (async (file: string, options?: object) => {
    const info = await actual.lstat(file, options);
    await seam.afterLstat?.(file);
    return info;
  }) as typeof actual.lstat;
  return { ...actual, lstat, default: { ...actual, lstat } };
});

const { readTreeFileNoFollow } = await import("../src/agent/sandbox/copy-read.js");

const posixOnly = process.platform === "win32" ? describe.skip : describe;
const SECRET = "HOST SECRET (e.g. ~/.config/gh/hosts.yml)\n";
const MAX = 1024 * 1024;

let base: string;
let copy: string;
let host: string;

beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), "fv-copy-walk-")));
  copy = join(base, "copy");
  host = join(base, "host-secrets");
  await mkdir(join(copy, "d"), { recursive: true });
  await mkdir(host);
  await writeFile(join(copy, "d", "notes.txt"), "edited in the sandbox\n");
  await writeFile(join(host, "notes.txt"), SECRET);
});

afterEach(async () => {
  seam.afterLstat = undefined;
  await rm(base, { recursive: true, force: true });
});

const swapIn = async (): Promise<void> => {
  await rename(join(copy, "d"), join(copy, "d.real"));
  await symlink(host, join(copy, "d"));
};

posixOnly("the copy walk re-checks every component after the open (S1-R2-01)", () => {
  it("refuses a folder swapped for a link between two lstat calls of the walk", async () => {
    let swapped = false;
    seam.afterLstat = async (file) => {
      if (swapped || file !== join(copy, "d")) return;
      swapped = true;
      await swapIn();
    };

    const read = await readTreeFileNoFollow(copy, "d/notes.txt", { maxBytes: MAX });

    expect(swapped).toBe(true);
    expect(read?.toString("utf8")).not.toBe(SECRET);
    expect(read).toBeUndefined();
  });

  it("still reads an ordinary copy file", async () => {
    const read = await readTreeFileNoFollow(copy, "d/notes.txt", { maxBytes: MAX });

    expect(read?.toString("utf8")).toBe("edited in the sandbox\n");
  });
});
