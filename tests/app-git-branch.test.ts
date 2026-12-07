import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, open, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { gitBranch, MAX_HEAD_BYTES, within } from "../src/app/git-branch.js";

/** Tests pass a long timeout so a loaded machine never turns a slow read into undefined, and so the
 * 250 ms default cannot hide a blocking read: the elapsed bound below then catches it. */
const SLOW_DISK_MS = 5_000;

describe("gitBranch (welcome card)", () => {
  const made: string[] = [];
  afterAll(async () => { await Promise.all(made.map((dir) => rm(dir, { recursive: true, force: true }))); });
  const temp = async (): Promise<string> => {
    const dir = await mkdtemp(path.join(tmpdir(), "fv-branch-"));
    made.push(dir);
    return dir;
  };

  it("reads the branch from .git/HEAD without running git", async () => {
    const root = await temp();
    await mkdir(path.join(root, ".git"));
    await writeFile(path.join(root, ".git", "HEAD"), "ref: refs/heads/feat/look\n");
    expect(await gitBranch(root, SLOW_DISK_MS)).toBe("feat/look");
  });

  it("follows the gitdir pointer of a worktree", async () => {
    const root = await temp();
    const real = path.join(root, "real-git");
    await mkdir(real);
    await writeFile(path.join(real, "HEAD"), "ref: refs/heads/lane/look\n");
    const work = path.join(root, "work");
    await mkdir(work);
    await writeFile(path.join(work, ".git"), "gitdir: ../real-git\n");
    expect(await gitBranch(work, SLOW_DISK_MS)).toBe("lane/look");
  });

  it("gives nothing for a detached HEAD, no repository or no root", async () => {
    const root = await temp();
    expect(await gitBranch(root, SLOW_DISK_MS)).toBeUndefined();
    expect(await gitBranch(undefined, SLOW_DISK_MS)).toBeUndefined();
    await mkdir(path.join(root, ".git"));
    await writeFile(path.join(root, ".git", "HEAD"), "0123456789abcdef0123456789abcdef01234567\n");
    expect(await gitBranch(root, SLOW_DISK_MS)).toBeUndefined();
  });

  /**
   * A crafted folder must never hang startup or fill memory: each case answers undefined at once.
   * (Reading /dev/zero whole takes ~0.6 s and 512 MB before V8 gives up, so the bound is tight.)
   */
  const quick = async (root: string): Promise<void> => {
    const started = Date.now();
    expect(await gitBranch(root, SLOW_DISK_MS)).toBeUndefined();
    expect(Date.now() - started).toBeLessThan(300);
  };
  const posix = process.platform !== "win32";

  it.skipIf(!posix || !existsSync("/dev/zero"))("refuses .git or HEAD symlinked to /dev/zero", { timeout: 3_000 }, async () => {
    const pointer = await temp();
    await symlink("/dev/zero", path.join(pointer, ".git"));
    await quick(pointer);
    const head = await temp();
    await mkdir(path.join(head, ".git"));
    await symlink("/dev/zero", path.join(head, ".git", "HEAD"));
    await quick(head);
  });

  it.skipIf(!posix)("refuses a FIFO as .git or HEAD without blocking on it", { timeout: 3_000 }, async () => {
    const pointer = await temp();
    execFileSync("mkfifo", [path.join(pointer, ".git")]);
    await quick(pointer);
    const head = await temp();
    await mkdir(path.join(head, ".git"));
    execFileSync("mkfifo", [path.join(head, ".git", "HEAD")]);
    await quick(head);
  });

  it("refuses a HEAD or pointer file larger than MAX_HEAD_BYTES, even when it starts like a real one", { timeout: 3_000 }, async () => {
    const huge = async (file: string, start: string): Promise<void> => {
      const handle = await open(file, "w");
      try {
        await handle.write(start);
        await handle.truncate(64 * 1024 * 1024);
      } finally {
        await handle.close();
      }
    };
    const head = await temp();
    await mkdir(path.join(head, ".git"));
    await huge(path.join(head, ".git", "HEAD"), "ref: refs/heads/main\n");
    await quick(head);
    const pointer = await temp();
    await mkdir(path.join(pointer, "real-git"));
    await writeFile(path.join(pointer, "real-git", "HEAD"), "ref: refs/heads/main\n");
    await huge(path.join(pointer, ".git"), "gitdir: real-git\n");
    await quick(pointer);
    const edge = await temp();
    await mkdir(path.join(edge, ".git"));
    await writeFile(path.join(edge, ".git", "HEAD"), "ref: refs/heads/main\n".padEnd(MAX_HEAD_BYTES, " "));
    expect(await gitBranch(edge, SLOW_DISK_MS)).toBe("main");
  });

  it("gives up on a lookup that takes longer than its timeout", async () => {
    const started = Date.now();
    expect(await within(new Promise<string>(() => undefined), 20)).toBeUndefined();
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(await within(Promise.resolve("main"), 20)).toBe("main");
    expect(await within(Promise.reject(new Error("boom")), 20)).toBeUndefined();
  });
});
