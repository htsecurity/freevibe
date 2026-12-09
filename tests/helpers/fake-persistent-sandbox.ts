/**
 * A stand-in for openPersistentSandbox in web tests (the hub's `openSandbox` seam): each open copies the
 * project into a fresh temp folder and returns an open sandbox around a fake minted executor whose copy
 * is that folder. It records every open's options (ports, network, fresh), can fail with any
 * SandboxFailure, answer `inUse`, refuse a network change (fail closed), or wait until the open is aborted.
 * Every command run inside is recorded (`runs()`) and answered by `setOutcome` (default: exit 0).
 * No engine, no VM.
 */
import { cp, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { openPersistentSandbox, PersistentSandboxResult } from "../../src/agent/sandbox/manager.js";
import type { ExecOutcome, ExecRequest, SandboxFailure } from "../../src/agent/sandbox/types.js";
import { workspacePaths } from "../../src/agent/sandbox/workspace/layout.js";
import { fakeSandboxExecutor } from "./fake-sandbox-executor.js";

type OpenOptions = Parameters<typeof openPersistentSandbox>[0];

export interface FakePersistentSandbox {
  readonly open: typeof openPersistentSandbox;
  /** The options of every open so far. */
  readonly calls: () => readonly OpenOptions[];
  /** The copy folder of the open that succeeded last. */
  readonly copy: () => string | undefined;
  readonly closes: () => number;
  /** What the next opens do: open (default), fail, in-use, or wait for the abort. */
  setBehaviour(next: Behaviour): void;
  /** A network change is refused (the sandbox keeps its network). */
  refuseNetwork(value: boolean): void;
  /** Every command the sandboxes' executors ran, across opens, in order. */
  readonly runs: () => readonly ExecRequest[];
  /** What each later command run inside the sandbox answers (default: exit 0, no output). */
  setOutcome(next: ((request: ExecRequest) => ExecOutcome) | undefined): void;
  cleanup(): Promise<void>;
}

export type Behaviour = { readonly kind: "open" } | { readonly kind: "fail"; readonly failure: SandboxFailure } | { readonly kind: "in-use" } | { readonly kind: "wait-abort" };

const aborted = (signal: AbortSignal | undefined): Promise<void> =>
  new Promise((resolve) => {
    if (signal === undefined) return;
    if (signal.aborted) resolve();
    else signal.addEventListener("abort", () => resolve(), { once: true });
  });

export function fakePersistentSandbox(): FakePersistentSandbox {
  let calls: readonly OpenOptions[] = [];
  let copies: readonly string[] = [];
  let behaviour: Behaviour = { kind: "open" };
  let refusesNetwork = false;
  let closes = 0;
  let runs: readonly ExecRequest[] = [];
  let outcome: ((request: ExecRequest) => ExecOutcome) | undefined;
  const ranOk = (): ExecOutcome => ({ kind: "ran", result: { exitCode: 0, timedOut: false, interrupted: false, output: "", droppedBytes: 0, ms: 1 } });
  const record = (request: ExecRequest): ExecOutcome => {
    runs = [...runs, request];
    return outcome?.(request) ?? ranOk();
  };

  const openCopy = async (options: OpenOptions): Promise<PersistentSandboxResult> => {
    // The executor root is a realpath (types.ts ExecutorCommon); macOS tmpdir() is a link (/var → /private/var).
    const copy = await realpath(await mkdtemp(path.join(tmpdir(), "fv-fake-psbx-")));
    copies = [...copies, copy];
    await cp(options.projectRoot, copy, { recursive: true, verbatimSymlinks: true, filter: (source) => !source.split(path.sep).includes(".git") });
    let network = options.network ?? "none";
    return {
      ok: true,
      executor: fakeSandboxExecutor({ projectRoot: options.projectRoot, root: copy, outcome: record }).executor,
      paths: workspacePaths("sbx-web-test"),
      manifest: { v: 1, id: "sbx-web-test", projectRoot: options.projectRoot, createdAt: 0, entries: [], excluded: [], ignoreFiles: [] },
      networkMode: () => network,
      setNetwork: async (mode) => {
        if (refusesNetwork) return false;
        network = mode;
        return true;
      },
      recheck: async () => true,
      close: async () => { closes += 1; },
    };
  };

  return {
    async open(options) {
      calls = [...calls, options];
      switch (behaviour.kind) {
        case "fail": return { ok: false, failure: behaviour.failure };
        case "in-use": return { ok: false, inUse: { pid: 4242 } };
        case "wait-abort":
          await aborted(options.signal);
          return openCopy(options);
        default: return openCopy(options);
      }
    },
    calls: () => calls,
    copy: () => copies.at(-1),
    closes: () => closes,
    setBehaviour: (next) => { behaviour = next; },
    refuseNetwork: (value) => { refusesNetwork = value; },
    runs: () => runs,
    setOutcome: (next) => { outcome = next; },
    async cleanup() {
      for (const copy of copies) await rm(copy, { recursive: true, force: true });
      copies = [];
    },
  };
}
