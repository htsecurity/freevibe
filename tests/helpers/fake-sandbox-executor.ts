/**
 * The only test file allowed to mint a SandboxExecutor, the SandboxLease it carries and a
 * ReviewedSelection: spec §15.14, A13.11. The brand casts below are allowed here by the eslint cast
 * ban and by tests/sandbox-arch.test.ts.
 *
 * Like the real minters, this file mints through one module-private createMintRegistry() per brand
 * (src/agent/sandbox/minted.ts): every fake is deeply frozen, and only the MintedCheck predicates
 * (isMintedLease, isMintedExecutor, isMintedSelection) are exported, never `mint`. Tests of policy.ts
 * and apply.ts inject these, so a spread, cloned or mutated fake is refused exactly as a forged real
 * one is. Lease loss and quiescence live in closures, so they still change after the freeze.
 *
 * Unlike the real minters, this helper mints values its caller chooses (that is what a test fake is
 * for), so arch rule (g) checks only that its registries stay private here. It is never reachable from
 * src/ (rule f). It still copies what it is given into values it builds, field by field. It is one of
 * the five files that may import createMintRegistry (arch rule r).
 *
 * It also exports never-true, non-genuine checks (fakeNonGenuine*Check), the only MintedCheck values
 * made outside minted.ts, so S4 and S22 can prove their factories throw on a check that is not genuine.
 *
 * Nothing here touches a container or the host: run() records the request and answers with the
 * configured outcome. Tests flip the lease and quiescence through the returned controls.
 */
import { createMintRegistry } from "../../src/agent/sandbox/minted.js";
import type {
  ExecOutcome,
  ExecRequest,
  HostArch,
  HostPlatform,
  IsolationTier,
  LostReason,
  MintedCheck,
  ReviewedSelection,
  SandboxExecutor,
  SandboxGrade,
  SandboxLease,
  SelectedChange,
} from "../../src/agent/sandbox/types.js";

export interface FakeSandboxOptions {
  readonly id?: string;
  /** The copy (tools work here). Defaults to a path that never exists on disk. */
  readonly root?: string;
  /** The real project. Never equal to, inside, or containing `root`. */
  readonly projectRoot?: string;
  readonly tier?: IsolationTier;
  /** Default: "auto" on vm-dedicated, "attended" otherwise (the only grade other tiers can have). */
  readonly grade?: SandboxGrade;
  readonly platform?: HostPlatform;
  readonly arch?: HostArch;
  readonly quiescent?: boolean;
  readonly promptNote?: string;
  /** Answer for every run() call. Default: exit 0 with empty output. */
  readonly outcome?: (request: ExecRequest) => ExecOutcome | Promise<ExecOutcome>;
}

export interface FakeSandbox {
  readonly executor: SandboxExecutor;
  readonly lease: SandboxLease;
  /** Every request run() received, in order. */
  readonly runs: () => readonly ExecRequest[];
  readonly stopCalls: () => number;
  readonly disposeCalls: () => number;
  /** Turns the lease lost for good, as a real lease does on any engine or VM change. */
  readonly loseLease: (reason: LostReason) => void;
  readonly setQuiescent: (value: boolean) => void;
}

export const FAKE_SANDBOX_ROOT = "/fake-freevibe-work/sbx-test/ws";
export const FAKE_PROJECT_ROOT = "/fake-project";
export const FAKE_PROMPT_NOTE = "Commands run inside an isolated copy of the project, never on the user's computer.";

const leases = createMintRegistry<SandboxLease>();
const executors = createMintRegistry<SandboxExecutor>();
const selections = createMintRegistry<ReviewedSelection>();

/** True only for a lease this helper minted, still frozen (never for a spread, clone or cast copy of one). */
export const isMintedLease: MintedCheck<SandboxLease> = leases.isMinted;
/** True only for an executor this helper minted, still frozen. */
export const isMintedExecutor: MintedCheck<SandboxExecutor> = executors.isMinted;
/** True only for a selection this helper minted, still frozen. */
export const isMintedSelection: MintedCheck<ReviewedSelection> = selections.isMinted;

/**
 * Sanctioned NON-genuine checks, one per slot (MintedCheck is invariant). Each answers false for every
 * value, so wiring one by accident fails closed, and isGenuineMintedCheck refuses it. S4 and S22 pass
 * them to their factories (CreateSandboxCommandAutoApproval, CreateApplyChanges) in a test and assert
 * the factory throws. The cast is allowed in this file only (eslint.config.js, arch rule c).
 */
function nonGenuineCheck<T>(): MintedCheck<T> {
  const neverMinted = (): boolean => false;
  return Object.freeze(neverMinted) as unknown as MintedCheck<T>;
}
export const fakeNonGenuineExecutorCheck: MintedCheck<SandboxExecutor> = nonGenuineCheck<SandboxExecutor>();
export const fakeNonGenuineLeaseCheck: MintedCheck<SandboxLease> = nonGenuineCheck<SandboxLease>();
export const fakeNonGenuineSelectionCheck: MintedCheck<ReviewedSelection> = nonGenuineCheck<ReviewedSelection>();

function ranOk(): ExecOutcome {
  return {
    kind: "ran",
    result: { exitCode: 0, timedOut: false, interrupted: false, output: "", droppedBytes: 0, ms: 1 },
  };
}

function makeLease(options: FakeSandboxOptions, lost: () => LostReason | undefined): SandboxLease {
  const tier = options.tier ?? "vm-dedicated";
  const grade = options.grade ?? (tier === "vm-dedicated" ? "auto" : "attended");
  // The cast below bypasses the lease union, so refuse the state the type forbids (auto off vm-dedicated).
  if (grade === "auto" && tier !== "vm-dedicated") throw new Error(`fake lease: grade auto exists only on vm-dedicated, not ${tier}`);
  const lease = {
    tier,
    grade,
    platform: options.platform ?? "darwin",
    arch: options.arch ?? "arm64",
    engineId: "fake-engine",
    ...(tier === "vm-dedicated"
      ? { vm: { hostagentPid: 4242, hostagentStartedAt: "Fri Dec  4 09:00:00 2026", bootId: "fake-boot" } }
      : {}),
    imageId: "sha256:fake",
    probedAt: 0,
    status: () => (lost() === undefined ? "active" : "lost"),
    lostReason: lost,
  };
  return leases.mint(lease as unknown as SandboxLease);
}

/** A minted fake lease alone, for tests that build the real executor around a fake engine (S1-R3-03). */
export function fakeSandboxLease(options: FakeSandboxOptions, lost: () => LostReason | undefined): SandboxLease {
  return makeLease(options, lost);
}

/** Builds a fake SandboxExecutor with controls. Every option has a safe default (grade auto, quiescent). */
export function fakeSandboxExecutor(options: FakeSandboxOptions = {}): FakeSandbox {
  let lostReason: LostReason | undefined;
  let quiescent = options.quiescent ?? true;
  let runs: readonly ExecRequest[] = [];
  let stops = 0;
  let disposals = 0;
  // Read every caller-owned option now: the caller keeps `options`, so run() must not read it later.
  const outcome = options.outcome;
  const lease = makeLease(options, () => lostReason);
  const executor = executors.mint({
    kind: "sandbox",
    id: options.id ?? "sbx-test",
    lease,
    root: options.root ?? FAKE_SANDBOX_ROOT,
    projectRoot: options.projectRoot ?? FAKE_PROJECT_ROOT,
    shellLabel: "/bin/bash (copia aislada)",
    promptNote: options.promptNote ?? FAKE_PROMPT_NOTE,
    run: async (request: ExecRequest): Promise<ExecOutcome> => {
      runs = [...runs, request];
      if (lostReason !== undefined) return { kind: "refused", failure: { kind: "lost", reason: lostReason } };
      return outcome ? outcome(request) : ranOk();
    },
    quiescent: () => quiescent,
    whileQuiescent: async <T>(work: () => Promise<T>) => (quiescent ? { ok: true, value: await work() } : { ok: false }),
    stop: async () => {
      stops += 1;
    },
    dispose: async () => {
      disposals += 1;
    },
  } as unknown as SandboxExecutor);
  return {
    executor,
    lease,
    runs: () => runs,
    stopCalls: () => stops,
    disposeCalls: () => disposals,
    loseLease: (reason) => {
      lostReason = lostReason ?? reason;
    },
    setQuiescent: (value) => {
      quiescent = value;
    },
  };
}

/** Mints a ReviewedSelection for apply tests (S22), as review-view.ts does after a human review. */
export function fakeReviewedSelection(sandboxId: string, entries: readonly SelectedChange[], reviewedAt = 0): ReviewedSelection {
  // Copy the entries field by field, so minting freezes the selection's own data, never the caller's objects.
  const copied = entries.map((entry) => ({
    index: entry.index,
    path: entry.path,
    kind: entry.kind,
    copySha256: entry.copySha256,
    realSha256AtReview: entry.realSha256AtReview,
  }));
  const selection = { sandboxId, entries: copied, reviewedAt };
  return selections.mint(selection as unknown as ReviewedSelection);
}
