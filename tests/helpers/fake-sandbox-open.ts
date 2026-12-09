/**
 * A stand-in for openPersistentSandbox in AppController tests: an open sandbox session around a fake
 * minted executor (fake-sandbox-executor.ts) whose copy is an empty temp folder. No engine, no VM.
 * Use it from a vi.mock factory of src/agent/sandbox/manager.js; `cleanup()` removes the copies.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { OpenSandboxResult } from "../../src/agent/sandbox/session.js";
import { workspacePaths } from "../../src/agent/sandbox/workspace/layout.js";
import { fakeSandboxExecutor } from "./fake-sandbox-executor.js";

export interface FakeSandboxOpener {
  open(options: { readonly projectRoot: string }): Promise<Extract<OpenSandboxResult, { ok: true }>>;
  /** How many sandbox sessions were closed. */
  closes(): number;
  cleanup(): Promise<void>;
}

export function fakeSandboxOpener(): FakeSandboxOpener {
  let copies: readonly string[] = [];
  let closes = 0;
  return {
    async open({ projectRoot }) {
      const copy = await mkdtemp(path.join(tmpdir(), "fv-fake-sbx-"));
      copies = [...copies, copy];
      return {
        ok: true,
        executor: fakeSandboxExecutor({ projectRoot, root: copy }).executor,
        paths: workspacePaths("sbx-test"),
        manifest: { v: 1, id: "sbx-test", projectRoot, createdAt: 0, entries: [], excluded: [], ignoreFiles: [] },
        networkMode: () => "none",
        setNetwork: async () => true,
        recheck: async () => true,
        close: async () => { closes += 1; },
      };
    },
    closes: () => closes,
    async cleanup() {
      const done = copies;
      copies = [];
      for (const copy of done) await rm(copy, { recursive: true, force: true });
    },
  };
}
