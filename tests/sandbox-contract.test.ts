// Compile-only checks for the A13 contract (spec §15.15, sandbox design C.5). `pnpm typecheck` covers
// tests/, and an unused @ts-expect-error is itself a compile error, so each numbered case below must
// fire or typecheck fails. The body is a function that is never called: the `declare const` values
// exist only for the type checker.
import type {
  HostToolContext,
  PermissionMode,
  Redactor,
  SandboxToolContext,
  ToolContext,
  AgentHost,
} from "../src/agent/types.js";
import type {
  ApplyChanges,
  CreateApplyChanges,
  CreateSandboxCommandAutoApproval,
  HostExecutor,
  MintedCheck,
  ReviewedSelection,
  SandboxCommandAutoApproval,
  SandboxExecutor,
  SandboxLease,
  UnattendedHost,
  GateDecision,
  RouteSnapshot,
} from "../src/agent/sandbox/types.js";
import { describe, expect, it } from "vitest";
// Type-only: createMintRegistry may be imported at runtime only by the minters (arch rule r).
import type { createMintRegistry, MintRegistry } from "../src/agent/sandbox/minted.js";
import { freevibePaths, freevibeWorkRoot } from "../src/lib/paths.js";
import {
  fakeNonGenuineExecutorCheck,
  fakeNonGenuineLeaseCheck,
  fakeNonGenuineSelectionCheck,
  fakeReviewedSelection,
  fakeSandboxExecutor,
  isMintedExecutor,
  isMintedLease,
  isMintedSelection,
} from "./helpers/fake-sandbox-executor.js";

declare const host: HostExecutor;
declare const sandbox: SandboxExecutor;
declare const redactor: Redactor;
declare const signal: AbortSignal;
declare const autoApprove: SandboxCommandAutoApproval;
declare const apply: ApplyChanges;
declare const agentHost: AgentHost;
declare const realLease: SandboxLease;
declare const minted: ReviewedSelection;
/** The container variant. Extract<…, { tier: "container-shared-vm" }> would be never: its tier is a two-member union. */
declare const containerLease: Exclude<SandboxLease, { readonly tier: "vm-dedicated" }>;
declare const createAutoApproval: CreateSandboxCommandAutoApproval;
declare const createApply: CreateApplyChanges;
/** A hand-written type guard: the right shape, but not made by createMintRegistry(). */
declare const plainGuard: (value: unknown) => value is SandboxExecutor;
/** A registry whose type is both brands at once (an intersection amplifier). */
declare const bothRegistry: MintRegistry<SandboxExecutor & SandboxLease>;
/** `any` without writing it (JSON.parse returns any), so no-explicit-any cannot catch it. */
type Json = ReturnType<typeof JSON.parse>;
/** A check annotated with `any`: what a widened real check would look like if MintedCheck<any> were callable. */
declare const looseCheck: MintedCheck<Json>;
/** A MintRegistry annotated with `any` (the interface, not createMintRegistry's return). */
declare const bothAny: MintRegistry<Json>;
/** What createMintRegistry<never>() and createMintRegistry<object>() return. */
declare const neverRegistry: MintRegistry<never>;
declare const objectRegistry: MintRegistry<object>;
/** createMintRegistry's own signature, without a runtime import. */
declare const makeRegistry: typeof createMintRegistry;

/** Never called: it only has to type-check. */
function contractCases() {
  const mode: PermissionMode = "ask";

  const base = { root: "/p", signal, mode, outBudgetChars: 1000, redactor };
  const hostCtx: HostToolContext = { ...base, executor: host };
  const sandboxCtx: SandboxToolContext = { ...base, executor: sandbox };
  const anyCtx: ToolContext = sandboxCtx;

  // Positive: the auto-approval input accepts a sandbox context.
  autoApprove(sandboxCtx);
  // Positive: narrowing a ToolContext by executor.kind reaches the sandbox branch.
  if (anyCtx.executor.kind === "sandbox") autoApprove(anyCtx);

  // 1. Host executor auto-approval does not compile.
  // @ts-expect-error a HostToolContext cannot reach the auto-approval path
  autoApprove(hostCtx);

  // 2. A ToolContext without an executor does not compile (no host default).
  // @ts-expect-error executor is required
  const noExecutor: ToolContext = { ...base };

  // 3. A SandboxToolContext holding a host executor does not compile.
  // @ts-expect-error executor must be a SandboxExecutor
  const mixed: SandboxToolContext = { ...base, executor: host };

  // 4. A lease cannot be written as a literal (brand symbol is not exported). Every other field is
  //    present (arch included), so the missing brand is the only error.
  // @ts-expect-error the brand property is missing, so a literal is never a lease
  const literalLease: SandboxLease = {
    tier: "vm-dedicated",
    grade: "auto",
    vm: { hostagentPid: 1, hostagentStartedAt: "t", bootId: "b" },
    platform: "darwin",
    arch: "arm64",
    engineId: "e",
    imageId: "sha256:x",
    probedAt: 0,
    status: () => "active",
    lostReason: () => undefined,
  };

  // 5. UnattendedHost without beforeRequest does not compile.
  // @ts-expect-error beforeRequest is required
  const noBudget: UnattendedHost = {
    unattended: true,
    executor: sandbox,
    emit: agentHost.emit,
    askPermission: async () => ({ kind: "deny", note: "Nobody can approve this now." }),
    ask: async () => ({ kind: "stop" }),
  };

  // 6. UnattendedHost cannot allow a permission request.
  const allows: UnattendedHost = {
    unattended: true,
    executor: sandbox,
    emit: agentHost.emit,
    // @ts-expect-error only deny is assignable
    askPermission: async () => ({ kind: "allow" }),
    ask: async () => ({ kind: "stop" }),
    beforeRequest: async (): Promise<GateDecision> => ({ kind: "allow", landingNote: false }),
  };

  // 7. UnattendedHost cannot answer add-key.
  const addsKey: UnattendedHost = {
    unattended: true,
    executor: sandbox,
    emit: agentHost.emit,
    askPermission: async () => ({ kind: "deny", note: "Nobody can approve this now." }),
    // @ts-expect-error add-key is excluded for unattended runs
    ask: async () => ({ kind: "add-key" }),
    beforeRequest: async (): Promise<GateDecision> => ({ kind: "allow", landingNote: false }),
  };

  // 8. Apply without a ReviewedSelection does not compile.
  // @ts-expect-error a plain object is not a ReviewedSelection
  void apply({ sandboxId: "s", entries: [], reviewedAt: 0 });

  // 9. A look-alike executor (kind "sandbox", a real lease, run() on the host) is not a SandboxExecutor.
  const lookAlike: SandboxToolContext = {
    ...base,
    // @ts-expect-error the executor brand is missing, so a literal is never a SandboxExecutor
    executor: {
      kind: "sandbox",
      id: "x",
      lease: realLease,
      projectRoot: "/real",
      root: "/p",
      shellLabel: "/bin/bash",
      promptNote: "Commands run in the copy.",
      run: host.run,
      quiescent: () => true,
      stop: async () => undefined,
      dispose: async () => undefined,
    },
  };

  // 10. billingAccepted is the literal false in v1 (A14.5): no paid opt-in exists.
  const paidRoute: RouteSnapshot = {
    alias: "freevibe/agent",
    providers: [],
    // @ts-expect-error only false is assignable
    billingAccepted: true,
  };

  // 11. Grade auto exists only on vm-dedicated: a container-tier lease is always attended.
  // Positive first, so the case cannot pass on `never`: containerLease really is the container variant.
  const containerTiers: readonly (typeof containerLease.tier)[] = ["container-shared-vm", "container-host-kernel"];
  const containerGrade: "attended" = containerLease.grade;
  // @ts-expect-error vm-dedicated is not a container tier, so the variant holds exactly the two container tiers
  const notContainer: typeof containerLease.tier = "vm-dedicated";
  // @ts-expect-error a container-tier lease's grade is "attended"
  const containerAuto: "auto" = containerLease.grade;

  // Positive: apply() takes a ReviewedSelection, which only review-view.ts mints; the cast ban forbids a cast here.
  void apply(minted);

  // Positive: policy (S4) and apply (S22) are built from injected MintedCheck predicates; the S0 fake's fit.
  const fakeAutoApproval: SandboxCommandAutoApproval = createAutoApproval({ isMintedExecutor, isMintedLease });
  const fakeApply: ApplyChanges = createApply({ isMintedSelection });
  // Positive: the fake's non-genuine checks fit the same slots, so S4 and S22 tests can assert their factory throws on them.
  const refusedAutoApproval = createAutoApproval({ isMintedExecutor: fakeNonGenuineExecutorCheck, isMintedLease: fakeNonGenuineLeaseCheck });
  const refusedApply = createApply({ isMintedSelection: fakeNonGenuineSelectionCheck });

  // 12. The predicates are typed per brand, so they cannot be swapped when injected.
  // @ts-expect-error a selection predicate is not an executor predicate
  const swapped = createAutoApproval({ isMintedExecutor: isMintedSelection, isMintedLease });
  // @ts-expect-error an executor predicate is not a selection predicate
  const swappedApply = createApply({ isMintedSelection: isMintedExecutor });

  // 13. MintedCheck is nominal: only createMintRegistry() (minted.ts) attaches its brand, so a plain guard never fits.
  // @ts-expect-error a type guard function is not a MintedCheck
  const guardCheck: MintedCheck<SandboxExecutor> = plainGuard;
  // @ts-expect-error a type guard function cannot be injected either
  const guardInjected = createAutoApproval({ isMintedExecutor: plainGuard, isMintedLease });

  // 14. MintedCheck is invariant: a registry of `never` (a predicate that claims nothing) or of any other type fits no slot.
  // @ts-expect-error MintedCheck<never> is not an executor predicate
  const neverExecutor = createAutoApproval({ isMintedExecutor: neverRegistry.isMinted, isMintedLease });
  // @ts-expect-error MintedCheck<never> is not a lease predicate
  const neverLease = createAutoApproval({ isMintedExecutor, isMintedLease: neverRegistry.isMinted });
  // @ts-expect-error MintedCheck<never> is not a selection predicate
  const neverSelection = createApply({ isMintedSelection: neverRegistry.isMinted });
  // @ts-expect-error a registry for executors that are also leases does not check leases
  const amplified: MintedCheck<SandboxLease> = bothRegistry.isMinted;

  // 15. `any` fits no slot: MintedCheck<any> is an uncallable type no value has, and a registry of `any` has neither isMinted nor mint.
  // @ts-expect-error a real check cannot be widened to MintedCheck<any>
  const loose: MintedCheck<Json> = objectRegistry.isMinted;
  // @ts-expect-error MintedCheck<any> is not an executor predicate
  const looseExecutor = createAutoApproval({ isMintedExecutor: looseCheck, isMintedLease });
  // @ts-expect-error MintedCheck<any> is not a lease predicate
  const looseLease = createAutoApproval({ isMintedExecutor, isMintedLease: looseCheck });
  // @ts-expect-error MintedCheck<any> is not a selection predicate
  const looseSelection = createApply({ isMintedSelection: looseCheck });
  // @ts-expect-error createMintRegistry takes no argument, so `as never` cannot satisfy a guard
  const neverArgument = makeRegistry<Json>(undefined as never);
  const anyRegistry = makeRegistry<Json>();
  // @ts-expect-error a registry of `any` has no isMinted
  const anyCheck = anyRegistry.isMinted;
  // @ts-expect-error a registry of `any` has no mint
  const anyMint = anyRegistry.mint;
  // @ts-expect-error a MintRegistry<any> annotation's check is MintedCheck<any>, which fits no slot
  const anyTyped = createAutoApproval({ isMintedExecutor: bothAny.isMinted, isMintedLease });

  // Positive: a plain AgentHost (normal session) needs no beforeRequest.
  const plainHost: AgentHost = { emit: agentHost.emit, askPermission: agentHost.askPermission, ask: agentHost.ask };

  // Paths.
  const workRoot: string = freevibeWorkRoot();
  const sandboxes: string = freevibePaths().sandboxes;

  return { noExecutor, mixed, literalLease, noBudget, allows, addsKey, lookAlike, paidRoute, containerTiers, containerGrade, notContainer, containerAuto, fakeAutoApproval, fakeApply, refusedAutoApproval, refusedApply, swapped, swappedApply, guardCheck, guardInjected, neverExecutor, neverLease, neverSelection, amplified, loose, looseExecutor, looseLease, looseSelection, neverArgument, anyRegistry, anyCheck, anyMint, anyTyped, plainHost, workRoot, sandboxes };
}

describe("sandbox contract", () => {
  it("compiles (each numbered case, an @ts-expect-error, is checked by pnpm typecheck)", () => {
    expect(typeof contractCases).toBe("function");
  });
});

describe("fake SandboxExecutor (tests/helpers/fake-sandbox-executor.ts)", () => {
  const identity: Redactor = { redact: (text) => text, redactCommandOutput: (text) => text, longestSecret: 0 };
  const request = { command: "ls", cwd: "/fake-freevibe-work/sbx-test/ws", timeoutMs: 1000, signal: new AbortController().signal };

  it("is a SandboxToolContext executor with an active auto lease by default", async () => {
    const fake = fakeSandboxExecutor();
    const context: SandboxToolContext = { root: fake.executor.root, signal: request.signal, mode: "ask", outBudgetChars: 1000, redactor: identity, executor: fake.executor };
    expect(context.executor.kind).toBe("sandbox");
    expect(fake.executor.lease.status()).toBe("active");
    expect(fake.executor.lease.grade).toBe("auto");
    expect(fake.executor.quiescent()).toBe(true);
    expect((await fake.executor.run(request)).kind).toBe("ran");
    expect(fake.runs()).toEqual([request]);
  });

  it("loses its lease for good and refuses every later command", async () => {
    const fake = fakeSandboxExecutor({ grade: "attended" });
    fake.loseLease("vm-changed");
    fake.loseLease("timeout");
    expect(fake.executor.lease.status()).toBe("lost");
    expect(fake.executor.lease.lostReason()).toBe("vm-changed");
    expect(await fake.executor.run(request)).toEqual({ kind: "refused", failure: { kind: "lost", reason: "vm-changed" } });
  });

  it("defaults a container-tier fake to grade attended and always carries a prompt note", () => {
    const fake = fakeSandboxExecutor({ tier: "container-shared-vm" });
    expect(fake.executor.lease.grade).toBe("attended");
    expect(fake.executor.lease.vm).toBeUndefined();
    expect(fake.executor.promptNote.length).toBeGreaterThan(0);
  });

  it("refuses to mint the lease state the type forbids (grade auto off vm-dedicated)", () => {
    expect(() => fakeSandboxExecutor({ tier: "container-host-kernel", grade: "auto" })).toThrow(/vm-dedicated/);
  });

  it("recognises only the objects it minted (spreads and clones are refused)", () => {
    const fake = fakeSandboxExecutor();
    expect(isMintedExecutor(fake.executor)).toBe(true);
    expect(isMintedLease(fake.executor.lease)).toBe(true);
    // Spread through `object` so the copy is not typed as a brand (rule c would flag a branded spread here).
    expect(isMintedExecutor({ ...(fake.executor as object) })).toBe(false);
    expect(isMintedLease({ ...(fake.lease as object) })).toBe(false);
    expect(isMintedExecutor(null)).toBe(false);
    const selection = fakeReviewedSelection("sbx-test", [{ index: 0, path: "a.ts", kind: "modified", copySha256: "c", realSha256AtReview: "r" }]);
    expect(isMintedSelection(selection)).toBe(true);
    expect(isMintedSelection({ ...(selection as object) })).toBe(false);
    expect(selection.entries).toHaveLength(1);
  });

  it("reports quiescence, stop and dispose through its controls", async () => {
    const fake = fakeSandboxExecutor({ quiescent: false });
    expect(fake.executor.quiescent()).toBe(false);
    fake.setQuiescent(true);
    expect(fake.executor.quiescent()).toBe(true);
    await fake.executor.stop();
    await fake.executor.dispose();
    expect([fake.stopCalls(), fake.disposeCalls()]).toEqual([1, 1]);
  });
});
