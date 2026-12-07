/**
 * Project instructions on a volume with no file ids (review R2-3): readRegularFile compared lstat and
 * fstat with `dev !== dev || ino !== ino`, which two zero inos pass, so an AGENTS.md swapped between the
 * lstat and the open was read into the model's prompt. Simulated on every OS: node:fs/promises reports
 * ino 0 for AGENTS.md, and the swap is staged inside the mocked `open`, after readRegularFile's lstat and
 * before the real open. Fail closed (identity.ts): such a file is not read at all ("no-file-id").
 */
import type * as FsPromises from "node:fs/promises";
import { renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTempProject, type TempProject } from "./helpers/temp-project.js";

const fsHook = vi.hoisted(() => ({ zeroIno: false, swapOnOpen: undefined as (() => void) | undefined }));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>();
  const isInstructions = (file: unknown): boolean => String(file).endsWith("AGENTS.md");
  const withoutIno = <T extends object>(info: T): T =>
    Object.assign(Object.create(Object.getPrototypeOf(info) as object) as T, info, { ino: typeof (info as { ino: unknown }).ino === "bigint" ? 0n : 0 });
  const lstat = (async (...args: Parameters<typeof actual.lstat>) => {
    const info = await actual.lstat(...args);
    return fsHook.zeroIno && isInstructions(args[0]) && info !== undefined ? withoutIno(info) : info;
  }) as typeof actual.lstat;
  const open = (async (...args: Parameters<typeof actual.open>) => {
    const swap = isInstructions(args[0]) ? fsHook.swapOnOpen : undefined;
    if (swap !== undefined) {
      fsHook.swapOnOpen = undefined;
      swap();
    }
    const handle = await actual.open(...args);
    if (fsHook.zeroIno && isInstructions(args[0])) {
      const stat = handle.stat.bind(handle);
      handle.stat = (async () => withoutIno(await stat({ bigint: true }))) as typeof handle.stat;
    }
    return handle;
  }) as typeof actual.open;
  return { ...actual, lstat, open, default: { ...actual, lstat, open } };
});

const { loadInstructions } = await import("../src/agent/instructions.js");

const ORIGINAL = "ORIGINAL instructions\n";
const SWAPPED = "SWAPPED-IN CONTENT\n";
const passthrough = { redact: (text: string) => text, redactCommandOutput: (text: string) => text, longestSecret: 0 };

let project: TempProject;
beforeEach(async () => {
  project = await createTempProject({ "AGENTS.md": ORIGINAL });
  writeFileSync(path.join(project.root, "other.txt"), SWAPPED);
});
afterEach(async () => {
  fsHook.zeroIno = false;
  fsHook.swapOnOpen = undefined;
  await project.cleanup();
});

const swapInOther = (): void => renameSync(path.join(project.root, "other.txt"), path.join(project.root, "AGENTS.md"));
const load = () => loadInstructions({ projectRoot: project.root, redactor: passthrough });
const texts = (loaded: Awaited<ReturnType<typeof load>>): string[] => loaded.files.map((file) => file.text);

describe("project instructions on a volume with no file ids", () => {
  it("does not read an AGENTS.md swapped after its lstat (ino 0 on both sides)", async () => {
    fsHook.zeroIno = true;
    let swapped = false;
    fsHook.swapOnOpen = () => {
      swapped = true;
      swapInOther();
    };
    const loaded = await load();
    expect(texts(loaded).join("")).not.toContain("SWAPPED-IN");
    // Refused right after the lstat: the file is never opened, so the swap never gets its window.
    expect(swapped).toBe(false);
    expect(loaded.files).toEqual([]);
    expect(loaded.skipped).toEqual([{ rel: "AGENTS.md", reason: "no-file-id" }]);
  });

  it("reads nothing there even when nothing was swapped: no file id, nothing to check", async () => {
    fsHook.zeroIno = true;
    const loaded = await load();
    expect(loaded.files).toEqual([]);
    expect(loaded.skipped).toEqual([{ rel: "AGENTS.md", reason: "no-file-id" }]);
  });

  it("control: with real file ids the file loads, and a swap after lstat is refused", async () => {
    expect(texts(await load())).toEqual([ORIGINAL]);
    fsHook.swapOnOpen = swapInOther;
    const loaded = await load();
    expect(loaded.files).toEqual([]);
    expect(loaded.skipped).toEqual([{ rel: "AGENTS.md", reason: "not-a-file" }]);
  });
});
