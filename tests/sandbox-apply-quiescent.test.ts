/**
 * S1-R2-01: a path walk in Node cannot be atomic (no openat), so apply reads the copy only while nothing
 * in the VM can write it. applySandboxWorkspace takes the copy with its executor's quiescence hold and the
 * reviewed hashes (required): the whole diff-and-apply runs inside the hold, and a sandbox that cannot be
 * confirmed quiet is never read.
 *
 * A fake "VM writer" swaps the copy folder `d` for a link to a host folder between two lstat calls of the
 * walk (node:fs/promises is wrapped for this file only), unless the hold has paused it, as a quiet sandbox
 * (no container of the project running) does for real.
 */
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type * as FsPromises from "node:fs/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { QuietSandboxCopy } from "../src/agent/sandbox/manager.js";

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

const { applySandboxWorkspace } = await import("../src/agent/sandbox/manager.js");

const posixOnly = process.platform === "win32" ? describe.skip : describe;
const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");
const EDITED = "edited in the sandbox\n";
const SECRET = "HOST SECRET (e.g. ~/.config/gh/hosts.yml)\n";

let base: string;
let root: string;
let copy: string;
let host: string;

beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), "fv-apply-quiet-")));
  root = join(base, "project");
  copy = join(base, "copy");
  host = join(base, "host-secrets");
  await mkdir(join(root, "d"), { recursive: true });
  await mkdir(join(copy, "d"), { recursive: true });
  await mkdir(host);
  await writeFile(join(root, "d", "notes.txt"), "project original\n");
  await writeFile(join(copy, "d", "notes.txt"), EDITED);
  await writeFile(join(host, "notes.txt"), SECRET);
});

afterEach(async () => {
  seam.afterLstat = undefined;
  await rm(base, { recursive: true, force: true });
});

interface VmWriter {
  paused: boolean;
  attempts: number;
  swaps: number;
}

/** A process in the VM that swaps `copy/d` for a host-folder link right after the walk lstat's it. */
function armVmWriter(): VmWriter {
  const vm: VmWriter = { paused: false, attempts: 0, swaps: 0 };
  seam.afterLstat = async (file) => {
    if (file !== join(copy, "d")) return;
    vm.attempts += 1;
    if (vm.paused || vm.swaps > 0) return;
    vm.swaps += 1;
    await rename(join(copy, "d"), join(copy, "d.real"));
    await symlink(host, join(copy, "d"));
  };
  return vm;
}

/** The copy with a hold that pauses the writer while work runs (a quiet sandbox), or refuses (`busy`). */
function heldCopy(vm: VmWriter | undefined, busy = false): QuietSandboxCopy {
  return {
    root: copy,
    whileQuiescent: async <T>(work: () => Promise<T>) => {
      if (busy) return { ok: false } as const;
      if (vm) vm.paused = true;
      try {
        return { ok: true, value: await work() } as const;
      } finally {
        if (vm) vm.paused = false;
      }
    },
  };
}

const reviewed = new Map([["d/notes.txt", sha256(EDITED)]]);

posixOnly("apply reads the copy only while the sandbox is quiet (S1-R2-01)", () => {
  it("a VM writer cannot swap a folder during the walk while the hold is taken", async () => {
    const vm = armVmWriter();

    const result = await applySandboxWorkspace(root, heldCopy(vm), { expected: reviewed });

    expect(vm.attempts).toBeGreaterThan(0);
    expect(vm.swaps).toBe(0);
    expect(result).toEqual({ applied: ["d/notes.txt"], skipped: [], skips: [] });
    expect(await readFile(join(root, "d", "notes.txt"), "utf8")).toBe(EDITED);
  });

  it("refuses without reading the copy when the sandbox cannot be confirmed quiet", async () => {
    const vm = armVmWriter();

    const result = await applySandboxWorkspace(root, heldCopy(vm, true), { expected: reviewed });

    expect(result).toEqual({ busy: true });
    expect(vm.attempts).toBe(0);
    expect(await readFile(join(root, "d", "notes.txt"), "utf8")).toBe("project original\n");
  });

  it("never writes an entry the user did not review (expected is required)", async () => {
    const result = await applySandboxWorkspace(root, heldCopy(undefined), { expected: new Map() });

    expect(result).toEqual({ applied: [], skipped: ["d/notes.txt"], skips: [{ path: "d/notes.txt", reason: "changed-after-review" }] });
    expect(await readFile(join(root, "d", "notes.txt"), "utf8")).toBe("project original\n");
  });
});
