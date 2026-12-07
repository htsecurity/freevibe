/**
 * Hardened reads (A13.3, A13.11 S3 duty): every file-content read by a tool opens with
 * O_RDONLY | O_NOFOLLOW | O_NONBLOCK, needs fstat().isFile() and the dev/ino of the preceding lstat.
 *
 * Cases: a FIFO (read_file errors in under 100 ms; edit_file, list_files and grep never hang), a file
 * swapped for a symlink between lstat and open, a file replaced by another one (dev/ino change), and a
 * planted directory symlink in the root that grep and list_files neither enter nor report the target of.
 * The swaps are staged through a hook on node:fs/promises lstat, as in tests/agent-secret-set.test.ts.
 * The grep worker's read (GREP_WORKER_READ_SOURCE) runs here with a wrapped node:fs, so the same swaps
 * reach it without a Worker.
 */
import type * as FsPromises from "node:fs/promises";
import * as fsSync from "node:fs";
import { execFileSync } from "node:child_process";
import { rename, symlink, unlink } from "node:fs/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDenyContext, type DenyContext } from "../src/agent/fs/deny.js";
import { sameFileIdentity } from "../src/agent/fs/identity.js";
import { createEditFileTool } from "../src/agent/tools/edit-file.js";
import { createFileLedger, type FileLedger } from "../src/agent/tools/file-ledger.js";
import { GREP_CANCELLED, GREP_MAX_FILE_BYTES, createGrepTool, runGrepWorker } from "../src/agent/tools/grep.js";
import { GREP_WORKER_READ_SOURCE } from "../src/agent/tools/grep-worker.js";
import { createListFilesTool } from "../src/agent/tools/list-files.js";
import { BINARY_SNIFF_BYTES, createReadFileTool, hardenedReadMessage, readHardened } from "../src/agent/tools/read-file.js";
import type { AnswerOrigin, HostToolContext, Tool } from "../src/agent/types.js";
import type { HostExecutor } from "../src/agent/sandbox/types.js";
import { createTempProject, type TempProject } from "./helpers/temp-project.js";

/** Runs once, right after lstat of a path ending in `suffix`: stages a swap between lstat and open. */
interface LstatHook {
  readonly suffix: string;
  /** Matching lstat calls to let through before this one fires (edit_file lstats the name once before reading). */
  readonly skip?: number;
  readonly run: () => Promise<void>;
}
const fsHooks = vi.hoisted(() => ({
  afterLstat: undefined as LstatHook | undefined,
  /**
   * Stands in for a volume with no file ids (some network and virtual drives report ino 0):
   * every lstat and every opened handle's stat says ino 0.
   */
  zeroIno: false,
  /**
   * With zeroIno: every stat also gives the same modification, change and creation times, as coarse FAT
   * times (2 s) do for two files written in one tick. Size and times then match for a same-length swap.
   */
  sameTimes: false,
  /** Whether a path ends in a `/`-written suffix: Windows paths end in `src\a.ts`. */
  endsWithSuffix: (file: string, suffix: string): boolean => file.replaceAll("\\", "/").endsWith(suffix),
  /** The same stats with ino 0, and the times fixed with `sameTimes` (the methods still work: they read `mode`). */
  withZeroIno: <T extends object>(info: T, sameTimes = false): T => Object.assign(Object.create(Object.getPrototypeOf(info) as object) as T, info, {
    ino: 0n,
    ...(sameTimes ? { mtimeNs: 1_000_000_000n, ctimeNs: 1_000_000_000n, birthtimeNs: 1_000_000_000n } : {}),
  }),
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>();
  const hooked = (async (...args: Parameters<typeof actual.lstat>) => {
    const info = await actual.lstat(...args);
    const hook = fsHooks.afterLstat;
    if (hook !== undefined && fsHooks.endsWithSuffix(String(args[0]), hook.suffix)) {
      if ((hook.skip ?? 0) > 0) fsHooks.afterLstat = { ...hook, skip: (hook.skip ?? 0) - 1 };
      else {
        fsHooks.afterLstat = undefined;
        await hook.run();
      }
    }
    return fsHooks.zeroIno && info !== undefined ? fsHooks.withZeroIno(info, fsHooks.sameTimes) : info;
  }) as typeof actual.lstat;
  const hookedOpen = (async (...args: Parameters<typeof actual.open>) => {
    const handle = await actual.open(...args);
    if (!fsHooks.zeroIno) return handle;
    const stat = handle.stat.bind(handle);
    handle.stat = (async (options?: { readonly bigint?: boolean }) => fsHooks.withZeroIno((await stat({ bigint: options?.bigint === true })) as object, fsHooks.sameTimes)) as typeof handle.stat;
    return handle;
  }) as typeof actual.open;
  return { ...actual, lstat: hooked, open: hookedOpen, default: { ...actual, lstat: hooked, open: hookedOpen } };
});

const isWin = process.platform === "win32";
const ORIGIN: AnswerOrigin = { provider: "mock", model: "m" };
const OUTSIDE_SECRET = "OUTSIDE_ONLY_CONTENT_42";

let project: TempProject;
let deny: DenyContext;
let ledger: FileLedger;
let context: HostToolContext;

function hostContext(root: string): HostToolContext {
  const executor: HostExecutor = { kind: "host", root, shellLabel: "/bin/bash", run: () => Promise.reject(new Error("no commands")) };
  return {
    root,
    signal: new AbortController().signal,
    mode: "auto-edit",
    outBudgetChars: 40_000,
    redactor: { redact: (text) => text, redactCommandOutput: (text) => text, longestSecret: 0 },
    executor,
  };
}

async function run<A>(tool: Tool<A>, raw: unknown): Promise<{ readonly content: string; readonly ok: boolean }> {
  const parsed = tool.parse(raw);
  if (!parsed.ok) return { content: parsed.error, ok: false };
  const prepared = await tool.prepare(parsed.args, context, ORIGIN);
  if (prepared.refusal !== undefined) return { content: prepared.refusal, ok: false };
  const result = await tool.execute(prepared.args, context);
  return { content: result.content, ok: result.ok };
}

const mkfifo = (path: string): void => {
  execFileSync("mkfifo", [path]);
};

beforeEach(async () => {
  project = await createTempProject({ "src/a.ts": "export const a = 1;\n" });
  deny = await createDenyContext(project.root);
  ledger = createFileLedger();
  context = hostContext(project.root);
});

afterEach(async () => {
  fsHooks.afterLstat = undefined;
  fsHooks.zeroIno = false;
  fsHooks.sameTimes = false;
  await project.cleanup();
});

describe.skipIf(isWin)("a FIFO in the project", () => {
  beforeEach(() => {
    mkfifo(project.path("pipe"));
  });

  it("makes read_file return an error in under 100 ms", async () => {
    const read = createReadFileTool({ deny, ledger });
    const started = performance.now();
    const out = await run(read, { path: "pipe" });
    const elapsed = performance.now() - started;
    expect(out).toEqual({ ok: false, content: "pipe is not a regular file (a pipe, socket or device); it was not read." });
    expect(elapsed).toBeLessThan(100);
  });

  it("never hangs edit_file, list_files or grep (a FIFO named .gitignore included)", async () => {
    mkfifo(project.path("src/.gitignore"));
    const edit = await run(createEditFileTool({ deny, ledger }), { path: "pipe", old_string: "a", new_string: "b" });
    expect(edit).toEqual({ ok: false, content: "pipe is not a regular file (a pipe, socket or device); it was not read." });
    const list = await run(createListFilesTool({ deny, ledger }), {});
    expect(list.content.split("\n")).toEqual(["pipe  (not a regular file)", "src/", "src/.gitignore  (not a regular file)", "src/a.ts"]);
    const grep = await run(createGrepTool({ deny, ledger }), { pattern: "export" });
    expect(grep).toEqual({ ok: true, content: "src/a.ts:1: export const a = 1;" });
  });

  it("is skipped by the grep worker even when handed to it directly", async () => {
    await symlink(project.path("src/a.ts"), project.path("link.ts"));
    const started = performance.now();
    const outcome = await runGrepWorker(
      {
        files: [
          { abs: project.path("pipe"), rel: "pipe" },
          { abs: project.path("link.ts"), rel: "link.ts" },
          { abs: project.path("src/a.ts"), rel: "src/a.ts" },
        ],
        source: "export",
        flags: "",
        maxStored: 10,
        rawLineChars: 200,
        maxBytes: GREP_MAX_FILE_BYTES,
        sniffBytes: BINARY_SNIFF_BYTES,
      },
      5_000,
    );
    expect(performance.now() - started).toBeLessThan(2_000);
    expect(outcome).toMatchObject({ finished: true, timedOut: false, total: 1, unreadable: 2, items: [["src/a.ts", 1, "export const a = 1;"]] });
  });
});

describe("a file swapped between lstat and open", () => {
  it("is not read when it became a symlink (O_NOFOLLOW)", async () => {
    await project.writeOutside("secret.txt", OUTSIDE_SECRET);
    const target = project.path("src/a.ts");
    fsHooks.afterLstat = {
      suffix: "src/a.ts",
      run: async () => {
        await unlink(target);
        await symlink(project.path("../outside/secret.txt"), target);
      },
    };
    expect(await readHardened(target)).toEqual({ ok: false, error: "changed" });
  });

  it("makes read_file report the change and return nothing from the link's target", async () => {
    await project.writeOutside("secret.txt", OUTSIDE_SECRET);
    const target = project.path("src/a.ts");
    let swapped = false;
    fsHooks.afterLstat = {
      suffix: "src/a.ts",
      run: async () => {
        swapped = true;
        await unlink(target);
        await symlink(project.path("../outside/secret.txt"), target);
      },
    };
    const out = await run(createReadFileTool({ deny, ledger }), { path: "src/a.ts" });
    expect(swapped).toBe(true);
    expect(out.ok).toBe(false);
    expect(out.content).not.toContain(OUTSIDE_SECRET);
  });

  it("is not read when another file replaced it (dev/ino change)", async () => {
    const target = project.path("src/a.ts");
    await project.write("src/other.ts", "export const other = 2;\n");
    fsHooks.afterLstat = {
      suffix: "src/a.ts",
      run: async () => {
        await rename(project.path("src/other.ts"), target);
      },
    };
    expect(await readHardened(target)).toEqual({ ok: false, error: "changed" });
  });

  it("makes edit_file refuse a file replaced after it was read", async () => {
    await run(createReadFileTool({ deny, ledger }), { path: "src/a.ts" });
    const target = project.path("src/a.ts");
    await project.write("src/other.ts", "export const a = 1;\n");
    fsHooks.afterLstat = {
      suffix: "src/a.ts",
      skip: 1,
      run: async () => {
        await rename(project.path("src/other.ts"), target);
      },
    };
    const out = await run(createEditFileTool({ deny, ledger }), { path: "src/a.ts", old_string: "1", new_string: "2" });
    expect(out).toEqual({ ok: false, content: "src/a.ts changed while it was being read; nothing was read. Try again." });
    expect(fsHooks.afterLstat).toBeUndefined();
  });
});

describe("the swap hook itself (Windows CI)", () => {
  it("matches a Windows path that ends in the suffix written with /", () => {
    expect(fsHooks.endsWithSuffix("C:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\fv-x\\src\\a.ts", "src/a.ts")).toBe(true);
    expect(fsHooks.endsWithSuffix("/tmp/fv-x/src/a.ts", "src/a.ts")).toBe(true);
    expect(fsHooks.endsWithSuffix("C:\\tmp\\fv-x\\src\\b.ts", "src/a.ts")).toBe(false);
  });
});

describe("a volume with no file ids (ino 0): nothing can show the file is the one checked, so nothing is read", () => {
  it("does not read a file another one replaced after lstat", async () => {
    fsHooks.zeroIno = true;
    const target = project.path("src/a.ts");
    await project.write("src/other.ts", "export const other = 2;\n");
    fsHooks.afterLstat = {
      suffix: "src/a.ts",
      run: async () => {
        await rename(project.path("src/other.ts"), target);
      },
    };
    expect(await readHardened(target)).toEqual({ ok: false, error: "no-file-id" });
  });

  it("does not read a same-length file swapped in when size and every time match (coarse FAT times)", async () => {
    fsHooks.zeroIno = true;
    fsHooks.sameTimes = true;
    const target = project.path("src/a.ts");
    await project.write("src/other.ts", "export const b = 2;\n");
    fsHooks.afterLstat = {
      suffix: "src/a.ts",
      run: async () => {
        await rename(project.path("src/other.ts"), target);
      },
    };
    expect(await readHardened(target)).toEqual({ ok: false, error: "no-file-id" });
  });

  it("refuses a file nobody touched too, and says why instead of asking to try again", async () => {
    fsHooks.zeroIno = true;
    expect(await readHardened(project.path("src/a.ts"))).toEqual({ ok: false, error: "no-file-id" });
    const message = hardenedReadMessage("no-file-id", "src/a.ts");
    expect(message).toContain("src/a.ts");
    expect(message).toContain("not read");
    expect(message).not.toContain("Try again");
  });
});

describe("a planted directory symlink in the root", () => {
  beforeEach(async () => {
    await project.writeOutside("leak/secret.txt", `${OUTSIDE_SECRET}\n`);
    await project.symlink(project.outside, "planted", isWin ? "junction" : "dir");
    await project.symlink(project.path("src"), "inner", isWin ? "junction" : "dir");
  });

  it("list_files shows it as a link, never enters it and never names its target", async () => {
    const out = await run(createListFilesTool({ deny, ledger }), {});
    expect(out.content.split("\n")).toEqual(["inner  (link)", "planted  (link)", "src/", "src/a.ts"]);
    expect(out.content).not.toContain(project.outside);
    expect(out.content).not.toContain("secret.txt");
    const pattern = await run(createListFilesTool({ deny, ledger }), { pattern: "**/*.txt" });
    expect(pattern.content).toBe("No files match **/*.txt.");
  });

  it("grep neither descends into it nor reports its target", async () => {
    const out = await run(createGrepTool({ deny, ledger }), { pattern: `${OUTSIDE_SECRET}|export` });
    expect(out.content).toBe("src/a.ts:1: export const a = 1;");
    expect(out.content).not.toContain(project.outside);
    expect(out.content).not.toContain("planted");
    expect(out.content).not.toContain("inner/");
  });

  it("refuses the link as an explicit path when it leaves the project", async () => {
    expect((await run(createGrepTool({ deny, ledger }), { pattern: "x", path: "planted" })).content).toBe("Paths must stay inside the project folder.");
    expect((await run(createListFilesTool({ deny, ledger }), { path: "planted/leak" })).content).toBe("Paths must stay inside the project folder.");
    expect((await run(createReadFileTool({ deny, ledger }), { path: "planted/leak/secret.txt" })).content).toBe("Paths must stay inside the project folder.");
  });
});

describe("a file swapped for a symlink to itself after lstat (same inode)", () => {
  it("is refused by O_NOFOLLOW alone (the dev/ino check would pass)", async () => {
    const target = project.path("src/a.ts");
    fsHooks.afterLstat = {
      suffix: "src/a.ts",
      run: async () => {
        await rename(target, project.path("src/moved.ts"));
        await symlink(project.path("src/moved.ts"), target);
      },
    };
    expect(await readHardened(target)).toEqual({ ok: false, error: "changed" });
  });
});

describe.skipIf(isWin)("a FIFO swapped in after lstat", () => {
  it("never blocks read_file's open (O_NONBLOCK) and is refused", async () => {
    const target = project.path("src/a.ts");
    fsHooks.afterLstat = {
      suffix: "src/a.ts",
      run: async () => {
        await unlink(target);
        mkfifo(target);
      },
    };
    const started = performance.now();
    expect(await readHardened(target)).toEqual({ ok: false, error: "changed" });
    expect(performance.now() - started).toBeLessThan(1_000);
  }, 3_000);
});

/* ───────────────────────── The grep worker's read, with a wrapped fs ───────────────────────── */

type WorkerRead = (file: string, maxBytes: number) => Buffer | null;
type MakeWorkerRead = (fs: Partial<typeof fsSync>, platform: string) => WorkerRead;

// The worker body is a plain-JavaScript string (spec §4.7); evaluating it is the only way to run it here.
const makeWorkerRead = new Function(`${GREP_WORKER_READ_SOURCE}\nreturn makeReadHardened;`)() as MakeWorkerRead;

interface Staged {
  readonly read: WorkerRead;
  readonly opened: Array<{ readonly file: string; readonly flags: number }>;
}

/** The worker's read over node:fs, with `swap` run right after the first lstat. */
function stagedWorkerRead(swap: () => void = () => undefined): Staged {
  const opened: Array<{ readonly file: string; readonly flags: number }> = [];
  let pending: (() => void) | undefined = swap;
  const fs: Partial<typeof fsSync> = {
    constants: fsSync.constants,
    lstatSync: ((file: fsSync.PathLike, options?: fsSync.StatSyncOptions) => {
      const info = fsSync.lstatSync(file, options);
      const run = pending;
      pending = undefined;
      run?.();
      return info;
    }) as typeof fsSync.lstatSync,
    openSync: ((file: fsSync.PathLike, flags: number) => {
      opened.push({ file: String(file), flags });
      return fsSync.openSync(file, flags);
    }) as typeof fsSync.openSync,
    fstatSync: fsSync.fstatSync,
    readSync: fsSync.readSync,
    closeSync: fsSync.closeSync,
  };
  return { read: makeWorkerRead(fs, process.platform), opened };
}

describe("the grep worker's hardened read", () => {
  it("reads a regular file with O_RDONLY | O_NOFOLLOW | O_NONBLOCK", () => {
    const staged = stagedWorkerRead();
    expect(staged.read(project.path("src/a.ts"), GREP_MAX_FILE_BYTES)?.toString()).toBe("export const a = 1;\n");
    const flags = staged.opened[0]?.flags ?? 0;
    const { O_NOFOLLOW, O_NONBLOCK } = fsSync.constants;
    if (!isWin) expect([flags & O_NOFOLLOW, flags & O_NONBLOCK]).toEqual([O_NOFOLLOW, O_NONBLOCK]);
  });

  it.skipIf(isWin)("never opens a FIFO (lstat must show a regular file)", () => {
    mkfifo(project.path("pipe"));
    const staged = stagedWorkerRead();
    expect(staged.read(project.path("pipe"), GREP_MAX_FILE_BYTES)).toBeNull();
    expect(staged.opened).toEqual([]);
  });

  it.skipIf(isWin)("refuses a file swapped for a symlink to itself after lstat (O_NOFOLLOW)", () => {
    const target = project.path("src/a.ts");
    const staged = stagedWorkerRead(() => {
      fsSync.renameSync(target, project.path("src/moved.ts"));
      fsSync.symlinkSync(project.path("src/moved.ts"), target);
    });
    expect(staged.read(target, GREP_MAX_FILE_BYTES)).toBeNull();
    expect(staged.opened).toHaveLength(1);
  });

  it("refuses a file replaced by another one after lstat (dev/ino)", () => {
    const target = project.path("src/a.ts");
    fsSync.writeFileSync(project.path("src/other.ts"), "export const other = 2;\n");
    const staged = stagedWorkerRead(() => {
      fsSync.renameSync(project.path("src/other.ts"), target);
    });
    expect(staged.read(target, GREP_MAX_FILE_BYTES)).toBeNull();
    expect(staged.opened).toHaveLength(1);
  });

  it("refuses a file over the size limit before opening it", () => {
    const staged = stagedWorkerRead();
    expect(staged.read(project.path("src/a.ts"), 4)).toBeNull();
    expect(staged.opened).toEqual([]);
  });
});

/**
 * A Windows-like node:fs for the worker's read: no O_NOFOLLOW, and every stat says ino 0 (a volume with no
 * file ids). With `sameTimes`, every stat also gives the same times (coarse FAT times).
 */
function zeroInoWorkerRead(swap: () => void, sameTimes = false): WorkerRead {
  let pending: (() => void) | undefined = swap;
  const zero = <T extends object>(info: T): T => fsHooks.withZeroIno(info, sameTimes);
  const windowsConstants = Object.fromEntries(Object.entries(fsSync.constants).filter(([name]) => name !== "O_NOFOLLOW" && name !== "O_NONBLOCK"));
  const fs: Partial<typeof fsSync> = {
    constants: windowsConstants as typeof fsSync.constants,
    lstatSync: ((file: fsSync.PathLike) => {
      const info = fsSync.lstatSync(file, { bigint: true });
      const run = pending;
      pending = undefined;
      run?.();
      return zero(info);
    }) as typeof fsSync.lstatSync,
    openSync: fsSync.openSync,
    fstatSync: ((fd: number) => zero(fsSync.fstatSync(fd, { bigint: true }))) as typeof fsSync.fstatSync,
    readSync: fsSync.readSync,
    closeSync: fsSync.closeSync,
  };
  return makeWorkerRead(fs, "win32");
}

describe("the grep worker's hardened read on a volume with no file ids (simulated Windows, ino 0)", () => {
  it("refuses a file replaced by another one after lstat", () => {
    const target = project.path("src/a.ts");
    fsSync.writeFileSync(project.path("src/other.ts"), "export const other = 2;\n");
    const read = zeroInoWorkerRead(() => {
      fsSync.renameSync(project.path("src/other.ts"), target);
    });
    expect(read(target, GREP_MAX_FILE_BYTES)).toBeNull();
  });

  it("refuses a same-length file swapped in when size and every time match (coarse FAT times)", () => {
    const target = project.path("src/a.ts");
    fsSync.writeFileSync(project.path("src/other.ts"), "export const b = 2;\n");
    const read = zeroInoWorkerRead(() => {
      fsSync.renameSync(project.path("src/other.ts"), target);
    }, true);
    expect(read(target, GREP_MAX_FILE_BYTES)).toBeNull();
  });

  it("refuses a file nobody touched too (skipped and counted, never read)", () => {
    expect(zeroInoWorkerRead(() => undefined)(project.path("src/a.ts"), GREP_MAX_FILE_BYTES)).toBeNull();
  });
});

describe("sameFileIdentity", () => {
  const base = { dev: 7n, ino: 0n };
  it("trusts dev/ino where the volume has file ids", () => {
    expect(sameFileIdentity({ ...base, ino: 42n }, { ...base, ino: 42n })).toBe(true);
    expect(sameFileIdentity({ ...base, ino: 42n }, { ...base, ino: 43n })).toBe(false);
    expect(sameFileIdentity({ ...base, ino: 42n }, { ...base, ino: 42n, dev: 8n })).toBe(false);
  });

  it("never calls two ino-0 stats the same file, even identical ones (fail closed)", () => {
    expect(sameFileIdentity(base, { ...base })).toBe(false);
  });
});

describe("grep after the worker", () => {
  it("drops a match whose file was swapped before the lines were read for display, and says so", async () => {
    await project.write("src/other.ts", "export const other = 2;\n");
    fsHooks.afterLstat = {
      suffix: "src/a.ts",
      run: async () => {
        await rename(project.path("src/other.ts"), project.path("src/a.ts"));
      },
    };
    const out = await run(createGrepTool({ deny, ledger }), { pattern: "const a" });
    expect(out).toEqual({ ok: true, content: "No matches.\n[1 matches not shown: the file changed during the search]" });
  });

  it("reports a cancelled search as a failure, never as 'No matches.'", async () => {
    const controller = new AbortController();
    controller.abort();
    context = { ...context, signal: controller.signal };
    const out = await run(createGrepTool({ deny, ledger }), { pattern: "export" });
    expect(out).toEqual({ ok: false, content: GREP_CANCELLED });
  });
});

