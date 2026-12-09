/**
 * src/agent/sandbox/types.ts — S0 contract for §15 "Sandbox and unattended runs" (amendment A13).
 *
 * Types only: no runtime code, no runtime dependency. Every persisted shape below is zod-parsed on
 * read by the module that owns the file (named in the comment). Type-only import cycles with
 * ../types.ts are intentional and erased at compile time.
 *
 * Threat model (S0 close). In scope: ACCIDENTAL fail-open wiring by a later slice of freevibe, such as a
 * stub or always-true predicate, a copied, spread or mutated minted value, a test fake reached from
 * src/, or a non-minter creating its own registry. Out of scope: DELIBERATE forgery by code in src/;
 * code that can edit src/ can import child_process, so the static rules below are defence in depth,
 * not a boundary. Against the AI, what matters is that nothing deserialised from model or tool output
 * can pass a MintedCheck: minted values are frozen plain objects, recognised by WeakSet identity, and
 * MintedCheck is nominal. Accepted, documented gaps: Vite-internal loaders (__vite_ssr_*, eval) that
 * reach tests/ under vitest (dist ships no tests/); copy shapes rule (g) misses (a const alias then a
 * copy, a rest-destructure then a spread, a parameter placed whole); bound functions; the brand
 * detector's known gaps (rule c works per line); Symbol.toPrimitive on string-typed fields.
 *
 * Brands. `SandboxLease` is minted only in src/agent/sandbox/probe.ts, `ReviewedSelection` only in
 * src/app/sandbox/review-view.ts and `SandboxExecutor` only in src/agent/sandbox/executor.ts (tests
 * mint fakes only in tests/helpers/fake-sandbox-executor.ts). The brand symbols are not exported, so
 * an object literal written from scratch cannot satisfy these types. The types alone do not stop a
 * forgery (a spread of a real value, a cast, an `any` value or a generic helper all compile), so:
 *   1. Runtime, at every trust decision (SandboxCommandAutoApproval, ApplyChanges, the executor's
 *      run()): each minter mints through its own module-private createMintRegistry() (./minted.ts),
 *      which deep-freezes the value and records it in a WeakSet, and exports only the `MintedCheck`
 *      predicate (isMintedLease in probe.ts, isMintedExecutor in executor.ts, isMintedSelection in
 *      review-view.ts). The predicate is true only for that exact object while it is frozen, so
 *      spreads, clones, JSON round-trips, `any` look-alikes and in-place writes (`executor.run =
 *      hostRun` throws in strict mode) are all refused. Policy and apply receive the predicates by
 *      injection (CreateSandboxCommandAutoApproval, CreateApplyChanges), and each factory throws
 *      unless isGenuineMintedCheck holds for every injected check; S4 and S22 each test that with the
 *      fake helper's non-genuine checks. Minted values are plain objects, arrays and functions only
 *      (mint throws on class instances, Map, Set, Date, proxies and accessor properties): behaviour
 *      is own-property closures, and state that changes after minting (lease status) lives in those
 *      closures, never in own properties.
 *   2. Types: MintedCheck is nominal and invariant and refuses `any` (AnyCheckRefused), so a stub
 *      predicate, another brand's check or an `any` annotation fits no slot without a cast.
 *   3. Static checks, defence in depth with known gaps: eslint.config.js bans casts to a brand or to
 *      MintedCheck outside its minting files; tests/sandbox-arch.test.ts type-checks the repo for
 *      brand forgeries (rule c), keeps tests/ out of src/ (rule f), keeps each minter's registry
 *      private and its minted values built from its own evidence (rule g), and lets only the three
 *      minters, the fake helper and tests/sandbox-minted.test.ts import createMintRegistry (rule r).
 *
 * The minter rule: a minting file binds createMintRegistry() to a module-level const it never exports
 * or passes on, and exports only `isMinted` plus producers that build the value from their own
 * evidence (probe results, a human review), never a function that mints an object its caller
 * supplies. Rule (g) checks the syntactic part; review covers the rest.
 */
import type {
  AgentHost,
  LoopAnswer,
  LoopQuestion,
  PermissionDecision,
  PermissionRequest,
  SandboxToolContext,
} from "../types.js";
import type { PrivacyClass } from "../../usage/types.js";

/* ───────────────────────── Tiers and grades (§15.2) ───────────────────────── */

/**
 * What the isolation boundary is. v1 has container tiers only. Seatbelt ("process", S27) and
 * Apple `container` (S29) are later contract changes, so every exhaustive switch must break then.
 */
export type IsolationTier =
  /** freevibe's own Colima profile; its VM mounts only freevibeWorkRoot(), proven by P2. */
  | "vm-dedicated"
  /** Colima default, Docker Desktop, OrbStack, Rancher Desktop: the VM can see your home folder, or that is unproven. */
  | "container-shared-vm"
  /** Docker Engine on Linux: containers share the host kernel. */
  | "container-host-kernel";

/**
 * auto: edits and commands in the copy run without prompts; unattended runs allowed.
 * attended: edits in the copy run without prompts, commands ask (§5.2), no unattended runs.
 * Grade auto exists only for vm-dedicated on darwin arm64, with every probe item passed and the
 * S17 gate constant set (§15.7).
 */
export type SandboxGrade = "auto" | "attended";

export type HostPlatform = "darwin" | "linux" | "win32";

/** v1 pins the image for arm64 only; x64 refuses with `unsupported-arch` until an amd64 pin exists (§15.6). */
export type HostArch = "arm64" | "x64";

export type EngineKind =
  | "colima-freevibe"
  | "colima-other"
  | "docker-desktop"
  | "orbstack"
  | "rancher-desktop"
  | "docker-engine";

/**
 * The closed set of programs src/agent/sandbox/host-spawn.ts may start, each resolved once to an
 * absolute path in fixed folders (never PATH). host-spawn.ts and src/agent/exec/run.ts are the only
 * files under src/agent/** and src/app/** that import node:child_process (§15.3, arch test).
 */
export type HostBinary = "docker" | "colima" | "cp" | "ps" | "caffeinate" | "osascript" | "tmutil" | "brew";

/** A local engine endpoint, resolved by src/agent/sandbox/engine/docker-cli.ts (§15.6). */
export interface EngineEndpoint {
  readonly kind: EngineKind;
  /** Absolute path to the docker CLI, found in fixed directories, never through PATH. */
  readonly dockerBin: string;
  /** Absolute path to colima, when the engine is a Colima profile. */
  readonly colimaBin?: string;
  /** Only local sockets. tcp:// and ssh:// engines are refused before this object exists. */
  readonly socket: `unix://${string}` | `npipe://${string}`;
  /**
   * `docker info` ID. Recorded and compared, but NOT a VM-identity signal: dockerd keeps it on the
   * VM disk, so it survives a VM restart with new mounts. VM identity is `VmIdentity` (§15.7).
   */
  readonly engineId: string;
  /** Linux only: rootless engines are labelled differently (§15.12). */
  readonly rootless?: boolean;
}

/**
 * Which VM instance P2 inspected (vm-dedicated only). Checked on the host before every command
 * (pid alive and same start time); any change makes the lease lost with `vm-changed` (§15.7).
 */
export interface VmIdentity {
  /** From ~/.colima/_lima/colima-freevibe/ha.pid: the Lima host agent that runs the vz VM. */
  readonly hostagentPid: number;
  /** `ps -o lstart= -p <pid>` at probe time; guards against pid reuse. */
  readonly hostagentStartedAt: string;
  /** /proc/sys/kernel/random/boot_id, read in a probe container and through `colima ssh`; equal (P1). */
  readonly bootId: string;
}

/* ───────────────────────── Probe and lease (§15.7) ───────────────────────── */

export type ProbeItemId = "P1" | "P2" | "P3" | "P4" | "P5" | "P6" | "P7" | "P8" | "P9" | "P10" | "P11" | "P12" | "P13" | "P14";

export interface ProbeItemResult {
  readonly id: ProbeItemId;
  readonly ok: boolean;
  readonly ms: number;
  /** One short line, already passed through safeLabel; never raw engine output. */
  readonly detail?: string;
}

export type LostReason =
  | "docker-error"
  | "inspect-mismatch"
  | "engine-changed"
  /** The Lima host agent pid or start time changed, or the VM boot id changed (VM restarted). */
  | "vm-changed"
  | "vm-stopped"
  | "timeout";

export type FolderRefusal =
  | "home"
  | "filesystem-root"
  | "system-folder"
  | "inside-freevibe-home"
  | "inside-work-root"
  | "ancestor-of-freevibe";

/** Every reason a sandbox is refused or stops. None of them ever leads to running on the host (Inv 1). */
export type SandboxFailure =
  | { readonly kind: "no-engine" }
  | { readonly kind: "engine-stopped"; readonly engine: EngineKind }
  | { readonly kind: "remote-engine" }
  | { readonly kind: "image-missing" }
  | { readonly kind: "image-mismatch" }
  | { readonly kind: "unsupported-arch"; readonly arch: HostArch }
  | { readonly kind: "probe"; readonly item: ProbeItemId }
  | { readonly kind: "unattended-unavailable"; readonly why: "tier" | "platform" | "gate-closed" }
  | { readonly kind: "lost"; readonly reason: LostReason }
  | { readonly kind: "folder"; readonly reason: FolderRefusal }
  | { readonly kind: "copy-too-large"; readonly files: number; readonly bytes: number }
  /** A source file changed (or became a link) while copy-in ran; the staging folder was deleted. */
  | { readonly kind: "copy-changed" }
  | { readonly kind: "disk-space"; readonly freeBytes: number }
  | { readonly kind: "busy"; readonly runId: string }
  /** An unattended run holds freevibe's VM exclusively (§15.10.4); sandbox sessions wait for it to end. */
  | { readonly kind: "vm-busy"; readonly runId: string };

declare const sandboxLeaseBrand: unique symbol;

/** Fields every lease carries, whatever its tier. */
interface SandboxLeaseCommon {
  readonly [sandboxLeaseBrand]: "SandboxLease";
  readonly platform: HostPlatform;
  readonly arch: HostArch;
  readonly engineId: string;
  /** Image ID (sha256:…) checked by P4 together with the rootfs tree hash; containers use this ID, never a tag. */
  readonly imageId: string;
  readonly probedAt: number;
  status(): "active" | "lost";
  lostReason(): LostReason | undefined;
}

/**
 * Proof that the applicable P1–P14 checks passed for this engine, VM instance, image and tier. Minted only by probe.ts.
 * `status()` turns "lost" on any docker error, inspect mismatch, engine ID change, VM identity change
 * or VM stop, and never comes back: a new lease needs a full new probe, P2 included.
 *
 * A union, so no state is fail-open: the VM identity is required exactly on vm-dedicated (an
 * `if (lease.vm)` guard can never skip the check), and only vm-dedicated can carry grade "auto".
 */
export type SandboxLease =
  | (SandboxLeaseCommon & {
      readonly tier: "vm-dedicated";
      readonly vm: VmIdentity;
      readonly grade: SandboxGrade;
    })
  | (SandboxLeaseCommon & {
      readonly tier: Exclude<IsolationTier, "vm-dedicated">;
      readonly vm?: never;
      readonly grade: "attended";
    });

declare const mintedCheckBrand: unique symbol;

/**
 * True only for `any`. Written so it stays deferred while T is generic: the usual `0 extends 1 & T`
 * collapses to false as soon as T is constrained to `object` (inside MintRegistry<T>), and the any
 * would then slip through when the interface is instantiated.
 */
export type IsAny<T> = boolean extends (T extends never ? true : false) ? true : false;

/** What MintedCheck<any> is: not callable and not inhabited by any value, so it fits no slot and nothing fits it. */
export interface AnyCheckRefused {
  readonly [mintedCheckBrand]: never;
  readonly anyIsRefused: never;
}

/**
 * Runtime proof that a value was minted by its brand's minting module (see the header, layer 3).
 * Built by createMintRegistry() in ./minted.ts: true only for an object in the minter's private
 * WeakSet that is still frozen, never decided by the shape.
 *
 * Nominal and invariant, so the predicate is tied to a registry of exactly T. The brand symbol is
 * type-only and not exported; minted.ts attaches it with the one allowed assertion (the arch test's
 * rule c and the eslint cast ban flag a MintedCheck assertion anywhere else but the fake helper's
 * never-true, non-genuine test checks). A hand-written type
 * guard therefore never fits, and the brand's `(t: T) => T` (a property, never a method, so it is
 * checked both ways) makes MintedCheck<never>, MintedCheck<A & B> or another brand's check fit no
 * slot. MintedCheck<any> is AnyCheckRefused, so neither an `any` annotation nor a registry of `any`
 * (whose return type has no isMinted) yields a check that fits every slot.
 *
 * The types cannot stop a real check being laundered into an always-true function of the same type
 * (`Object.assign(() => true, check)`, `new Proxy(check, …)`, a generic that returns its template's
 * type, a type guard that narrows a plain function); no static rule looks for those deliberate shapes.
 * isGenuineMintedCheck (./minted.ts) refuses them all, and every CreateSandboxCommandAutoApproval and
 * CreateApplyChanges implementation asserts it on each injected check before it returns.
 */
export type MintedCheck<T> =
  IsAny<T> extends true ? AnyCheckRefused : ((value: unknown) => value is T) & { readonly [mintedCheckBrand]: (t: T) => T };

/** The predicates auto-approval needs, injected by the caller (the S0 fake's in tests, probe.ts and executor.ts later). */
export interface SandboxMintChecks {
  readonly isMintedExecutor: MintedCheck<SandboxExecutor>;
  readonly isMintedLease: MintedCheck<SandboxLease>;
}

export type ProbeReport =
  | { readonly ok: true; readonly lease: SandboxLease; readonly items: readonly ProbeItemResult[] }
  | { readonly ok: false; readonly failure: SandboxFailure; readonly items: readonly ProbeItemResult[] };

/* ───────────────────────── Executor seam (§15.3) ───────────────────────── */

export interface ExecRequest {
  readonly command: string;
  /** Absolute host path inside `executor.root` (realpath). The sandbox maps it under /work. */
  readonly cwd: string;
  /** Default 120 s, max 600 s (§5.4). The sandbox also enforces it inside the VM (§15.6). */
  readonly timeoutMs: number;
  readonly signal: AbortSignal;
  readonly onOutputLine?: (line: string) => void;
}

export interface ExecResult {
  /** null when killed (timeout, Esc, stop, disk guard). */
  readonly exitCode: number | null;
  readonly timedOut: boolean;
  readonly interrupted: boolean;
  /** The §15.6 disk guard killed the command (free space or copy growth). */
  readonly diskGuard?: boolean;
  /** Combined stdout and stderr as received, before redaction (run-command.ts redacts). */
  readonly output: string;
  /** Bytes dropped by the 50 MB stream cap. */
  readonly droppedBytes: number;
  readonly ms: number;
}

export type ExecOutcome =
  | { readonly kind: "ran"; readonly result: ExecResult }
  /** The sandbox refused or was lost. Nothing ran anywhere else (Inv 1). */
  | { readonly kind: "refused"; readonly failure: SandboxFailure };

interface ExecutorCommon {
  /** realpath of the folder tools work in: the project (host) or the copy (sandbox). Equals ToolContext.root. */
  readonly root: string;
  /** Shell label for prompts and the §6.1 environment block, e.g. "/bin/bash (copia aislada)". */
  readonly shellLabel: string;
  run(request: ExecRequest): Promise<ExecOutcome>;
}

/** src/agent/exec/host-executor.ts (S4) wraps run.ts. Never constructed in a sandbox session. */
export interface HostExecutor extends ExecutorCommon {
  readonly kind: "host";
  /** The host keeps the §6.1 line "Commands run on the user's real computer…". */
  readonly promptNote?: never;
}

declare const sandboxExecutorBrand: unique symbol;

/**
 * src/agent/sandbox/executor.ts (S21). One per session, fixed for the session's life. Branded, so an
 * object that merely says kind: "sandbox" (and runs on the host) can never reach
 * SandboxCommandAutoApproval.
 */
/** What SandboxExecutor.whileQuiescent gives back: the work's value, or `ok: false` when it never ran. */
export type QuiescentRun<T> = { readonly ok: true; readonly value: T } | { readonly ok: false };

export interface SandboxExecutor extends ExecutorCommon {
  readonly [sandboxExecutorBrand]: "SandboxExecutor";
  readonly kind: "sandbox";
  readonly id: string;
  readonly lease: SandboxLease;
  /**
   * Replaces the §6.1 rule line "Commands run on the user's real computer…" (S9). Required, so a
   * sandbox session can never keep the host line. At most 350 characters; the §6.1 size test counts
   * the longest note.
   */
  readonly promptNote: string;
  /** realpath of the real project. Never equal to, inside, or containing `root`; never touched by run(). */
  readonly projectRoot: string;
  /**
   * True only when no container of this sandbox can be running, confirmed by one of (§15.5):
   * the engine answered and listed no container labelled with this sandbox id; or freevibe's VM is
   * confirmed down (its host agent pid is gone); or the host booted after this sandbox's last
   * container start (containers have no restart policy). Host file tools run only while this is true.
   */
  quiescent(): boolean;
  /**
   * Runs `work` while nothing in the VM can write the copy (S1 review R2-01): no command of this executor
   * starts until `work` settles, none is running, and the engine has just listed no container labelled
   * with this sandbox id. `ok: false` (and `work` never runs) when that cannot be confirmed in time.
   */
  whileQuiescent<T>(work: () => Promise<T>): Promise<QuiescentRun<T>>;
  /** `docker kill` of the running command container, if any. Resolves when the engine confirms. */
  stop(): Promise<void>;
  /**
   * Removes every container this executor created, confirms quiescence, then parks the copy: an
   * atomic rename out of freevibeWorkRoot() into ~/.freevibe/sandboxes/<id>/parked/, where no VM sees it.
   */
  dispose(): Promise<void>;
}

export type Executor = HostExecutor | SandboxExecutor;

/**
 * The only input policy.ts may use to approve a command without a prompt (§15.4). Typed on
 * SandboxToolContext, so a host context cannot reach it. Built by CreateSandboxCommandAutoApproval
 * from injected SandboxMintChecks, since policy.ts lands in S4 before executor.ts and probe.ts exist
 * and its tests use the S0 fake's predicates. Implementation: checks.isMintedExecutor(executor), then
 * read the lease once (`const lease = executor.lease`) and decide on that const only:
 * checks.isMintedLease(lease) && lease.status() === "active" && lease.grade === "auto" &&
 * executor.quiescent(), and the mode is not plan. run() re-checks the lease and the VM identity
 * before it creates the container.
 */
export type SandboxCommandAutoApproval = (context: SandboxToolContext) => boolean;

/**
 * policy.ts (S4) exports one of these; the session passes isMintedExecutor and isMintedLease. It
 * throws unless isGenuineMintedCheck (./minted.ts) holds for both checks, before it returns. S4 tests
 * that it throws for fakeNonGenuineExecutorCheck and fakeNonGenuineLeaseCheck (the fake helper).
 */
export type CreateSandboxCommandAutoApproval = (checks: SandboxMintChecks) => SandboxCommandAutoApproval;

/* ───────────────────────── Workspace (§15.5) ───────────────────────── */

export type ExclusionReason =
  | "deny-list"
  | "git-dir"
  | "node-modules"
  | "gitignored"
  | "skip-list"
  | "symlink"
  | "special-file"
  | "hard-link"
  | "too-large";

/** One copied file. Paths are POSIX, relative to the project root, in their on-disk spelling. */
export interface ManifestEntry {
  readonly path: string;
  readonly size: number;
  readonly sha256: string;
  readonly mode: number;
}

/** ~/.freevibe/sandboxes/<id>/manifest.json (0600), written by workspace/manifest.ts, never visible to the VM. */
export interface WorkspaceManifest {
  readonly v: 1;
  readonly id: string;
  readonly projectRoot: string;
  readonly createdAt: number;
  readonly entries: readonly ManifestEntry[];
  /** Counts only; the names of denied files are never stored. */
  readonly excluded: readonly { readonly reason: ExclusionReason; readonly count: number }[];
  /**
   * Paths (relative, from `entries`) of every ignore file copied into base/ (root and nested
   * .gitignore). Review composes the baseline matcher from these per folder, exactly as copy-in did,
   * and unions it with the real project's current matcher.
   */
  readonly ignoreFiles: readonly string[];
}

/* ───────────────────────── Review and apply (§15.9) ───────────────────────── */

export type ChangeKind = "added" | "modified" | "deleted";

/** Where the result came from. Unattended results pre-select only source and data files (§15.9.4). */
export type ReviewOrigin = "session" | "unattended";

/** Flagged: shown unselected; must be opened before it can be selected; `a` never applies it. */
export type FlagReason =
  | "deletion"
  | "binary"
  | "package-manifest"
  | "lockfile"
  | "build-runner"
  | "ci"
  | "editor-autorun"
  | "git-adjacent"
  | "ignore-file"
  | "instructions"
  | "exec-bit"
  /** The real file is executable, or `server.js` when package.json has no start script. */
  | "runs-on-host"
  /** Named by the real project's install-time scripts or git-hook configs (husky, simple-git-hooks, lint-staged). */
  | "called-by-hook"
  /** Build and tool configs that tools or editor extensions run as code. */
  | "tool-config"
  /** J0 shape rows (parser-free, from the entry's own path and first bytes): named like a githooks(5) hook. */
  | "git-hook-name"
  /** J0 shape row: a segment starts with a dot (an empty `.gitkeep` / `.keep` excepted). */
  | "dot-path"
  /** J0 shape row: a script extension, or content starting with `#!`. */
  | "script"
  /** J0 shape row: a config file at the root or next to a package manifest. */
  | "project-config";

/** Blocked: listed, never selectable, never written. Enter shows the content read-only. */
export type BlockReason =
  | "git-dir"
  /** HEAD, commondir, gitdir or packed-refs anywhere, or any path inside a folder that would look like a git directory. */
  | "git-metadata"
  | "deny-list"
  | "launcher"
  /** Files that package managers, build tools or other AI agents run or load on their own. */
  | "host-autorun"
  /** The copy-in rules would have excluded this path, or its real target exists but was excluded. */
  | "excluded-path"
  /** Native or VM code by magic number or extension (ELF, Mach-O, PE, wasm, pyc, .node, .so, .dylib, .dll, .class, .jar). */
  | "executable-format"
  | "symlink"
  | "special-file"
  | "name-collision"
  | "short-name"
  | "real-path-symlink"
  | "too-large"
  | "ignored"
  /** The review could not gather every fact it needs (a cap, an unreadable folder or ignore file, an untrusted baseline): every change is blocked. */
  | "review-incomplete";

export interface ChangeEntry {
  /** Quarantine index: apply addresses entries by index, never by a name chosen inside the sandbox. */
  readonly index: number;
  /** As found in the copy; displayed only through SafeText. */
  readonly path: string;
  readonly kind: ChangeKind;
  readonly added: number;
  readonly removed: number;
  /** lstat size in the copy; too-large is decided from this, before any open. */
  readonly sizeInCopy: number;
  readonly baseSha256: string | null;
  readonly copySha256: string | null;
  /** Hash of the real file when the review screen opened (hardened read); null when absent. */
  readonly realSha256AtReview: string | null;
  readonly flags: readonly FlagReason[];
  readonly block?: BlockReason;
  /** The real file changed since the copy was made (three-way check). */
  readonly conflict: boolean;
  /** Shown ticked when the screen opens: no flag, no block, no conflict, and (unattended) a source or data extension. */
  readonly preselected: boolean;
  /** Risky lines shown inline (package.json scripts, changed lockfile `resolved` URLs). Untrusted text. */
  readonly riskyLines: readonly string[];
}

/** Why review refuses to build a change set; the only offer is to discard the copy (§15.9.1). */
export type ChangeSetRefusal =
  | { readonly kind: "base-mismatch" }
  | { readonly kind: "not-quiescent" }
  | { readonly kind: "too-many-entries"; readonly count: number }
  | { readonly kind: "too-many-bytes"; readonly bytes: number }
  | { readonly kind: "disk-space"; readonly freeBytes: number };

export type ChangeSetResult =
  | { readonly ok: true; readonly origin: ReviewOrigin; readonly entries: readonly ChangeEntry[] }
  | { readonly ok: false; readonly refusal: ChangeSetRefusal };

export interface SelectedChange {
  readonly index: number;
  readonly path: string;
  readonly kind: ChangeKind;
  readonly copySha256: string | null;
  readonly realSha256AtReview: string | null;
}

declare const reviewedSelectionBrand: unique symbol;

/** Minted only by src/app/sandbox/review-view.ts after a human used the TTY review screen. */
export interface ReviewedSelection {
  readonly [reviewedSelectionBrand]: "ReviewedSelection";
  readonly sandboxId: string;
  readonly entries: readonly SelectedChange[];
  readonly reviewedAt: number;
}

export interface ApplyResult {
  readonly applied: readonly string[];
  /** Real file or copy changed after review, or the merged-tree checks blocked it: not written. */
  readonly conflicts: readonly string[];
  /** One /deshacer entry covers the whole apply (file content only). */
  readonly undoTurnId: string;
}

/**
 * src/agent/sandbox/review/apply.ts. Runner and headless code never import that file (arch test).
 * Built by CreateApplyChanges from an injected isMintedSelection (review-view.ts; the S0 fake's in
 * tests), and refuses, before any read or write, a selection that predicate rejects.
 */
export type ApplyChanges = (selection: ReviewedSelection) => Promise<ApplyResult>;

/**
 * apply.ts (S22) exports one of these; the review screen passes isMintedSelection. It throws unless
 * isGenuineMintedCheck (./minted.ts) holds for it, before it returns. S22 tests that it throws for
 * fakeNonGenuineSelectionCheck (the fake helper).
 */
export type CreateApplyChanges = (checks: { readonly isMintedSelection: MintedCheck<ReviewedSelection> }) => ApplyChanges;

/* ───────────────────────── Unattended runs (§15.10) ───────────────────────── */

export type BudgetPreset = "two-hours" | "until-0700" | "custom";

/** Shown on the delegate card and stored in run.json. */
export interface UnattendedBudget {
  readonly preset: BudgetPreset;
  /** Upstream attempts, 429s included ("peticiones*"). May overshoot by at most routerMaxAttempts − 1 (= 4). */
  readonly maxAttempts: number;
  /** Wall-clock deadline, epoch ms. */
  readonly deadline: number;
  /** Optional pace, upstream attempts per rolling hour across every freevibe process. */
  readonly pacePerHour?: number;
  /** This run's own keyless-Kilo attempts per rolling hour. Set (default 60) whenever keyless Kilo is in the route. */
  readonly kiloPacePerHour?: number;
  /** Per command; default 120 000, max 600 000. */
  readonly commandTimeoutMs: number;
}

/**
 * From the catalog (S23 adds the field): "never" = the provider cannot charge (no billing exists or
 * a hard free cap); "possible" = it charges when the account has billing on (Cloudflare Workers Paid,
 * Gemini in a billed Cloud project); "unknown" = not checked.
 */
export type ProviderBilling = "never" | "possible" | "unknown";

/** The route is fixed when the run starts: the runner's gateway is built from this snapshot only. */
export interface RouteSnapshot {
  readonly alias: string;
  /** Ordered, resolved model IDs for the primary route. A later config change cannot alter them. */
  readonly candidates: readonly { readonly provider: string; readonly model: string }[];
  readonly providers: readonly {
    readonly id: string;
    readonly privacy: PrivacyClass;
    readonly keyless: boolean;
    /** Only "never" (A14.5): the runner filters out "possible" and "unknown" before the snapshot exists. */
    readonly billing: Extract<ProviderBilling, "never">;
  }[];
  /**
   * Always false in v1 (amendment A14.5): unattended runs never use a provider that can charge money,
   * so no provider with billing "possible" or "unknown" is ever in `providers`, and the card has no
   * opt-in tick. A paid opt-in would need its own decision and a contract change here.
   */
  readonly billingAccepted: false;
  /** Present only when the user accepted local fallback on the card. */
  readonly localModel?: string;
}

/**
 * What the loop tells the host before every upstream send (S11). Every send goes through one
 * function that calls AgentHost.beforeRequest once: first sends, countdown resends, §6.4 retries
 * (empty, stream broken, stall, context), markup-leak retries and summaries.
 */
export interface RequestGate {
  readonly step: number;
  /** Upstream attempts so far, counted from `attempt` events, 429s included. */
  readonly attemptsUsed: number;
  /** Requests the loop sent to the embedded gateway. */
  readonly appRequests: number;
  readonly startedAt: number;
  readonly now: number;
}

export type BudgetStop = "requests" | "deadline" | "stuck" | "user" | "sandbox-lost";

export type GateDecision =
  /** landingNote: true once, at 90 % of maxAttempts or of the time; the loop appends the §15.10 note. */
  | { readonly kind: "allow"; readonly landingNote: boolean }
  /** shared-hour covers both the all-process Kilo hour (180) and this run's own kiloPacePerHour. */
  | { readonly kind: "wait"; readonly until: number; readonly reason: "pace" | "shared-hour" | "bench" }
  | { readonly kind: "stop"; readonly reason: BudgetStop };

/** Unattended answers exclude `add-key` (nobody is there) and `continue` (a note is always sent instead). */
export type UnattendedAnswer = Exclude<LoopAnswer, { readonly kind: "add-key" } | { readonly kind: "continue" }>;

/**
 * src/agent/unattended/host.ts (S23). Carries its executor, so headless and runner code take one
 * typed object, never an AgentHost and an Executor side by side.
 */
export interface UnattendedHost extends AgentHost {
  readonly unattended: true;
  readonly executor: SandboxExecutor;
  /** Always deny with the note "Nobody can approve this now." Auto-approval lives only in policy.ts. */
  askPermission(request: PermissionRequest): Promise<Extract<PermissionDecision, { readonly kind: "deny" }>>;
  ask(question: LoopQuestion): Promise<UnattendedAnswer>;
  /** Required: no budget, no run. */
  beforeRequest(gate: RequestGate): Promise<GateDecision>;
}

export type EndReason = "done" | "requests" | "deadline" | "quota" | "stuck" | "user" | "sandbox-lost" | "error";

export type RunStatus = "starting" | "running" | "waiting" | "finished" | "stopped" | "interrupted" | "failed";

/** ~/.freevibe/sandboxes/<id>/run.json (0600). Written once at start by the runner. */
export interface RunRecord {
  readonly v: 1;
  readonly id: string;
  readonly projectRoot: string;
  /** Redacted task text, at most 2 KB. */
  readonly task: string;
  readonly createdAt: number;
  readonly budget: UnattendedBudget;
  readonly route: RouteSnapshot;
  readonly tier: IsolationTier;
  readonly lang: "en" | "es";
}

/** ~/.freevibe/sandboxes/<id>/status.json (0600). Rewritten by temp + rename after every step. */
export interface RunStatusFile {
  readonly v: 1;
  readonly id: string;
  readonly status: RunStatus;
  readonly step: number;
  readonly attemptsUsed: number;
  readonly byProvider: Readonly<Record<string, number>>;
  readonly waitingUntil?: number;
  readonly endedBy?: EndReason;
  readonly updatedAt: number;
}

/**
 * One line of ~/.freevibe/sandboxes/<id>/progress.jsonl (0600, append-only, each line under 4 KB).
 * Every string field can carry model text: `freevibe jobs` prints each one through stripTerminal and
 * safeLabel, never raw.
 */
export type ProgressEvent =
  | { readonly v: 1; readonly k: "start"; readonly t: number; readonly resumed: boolean }
  | { readonly v: 1; readonly k: "probe"; readonly t: number; readonly ok: boolean; readonly items: readonly ProbeItemResult[] }
  | { readonly v: 1; readonly k: "attempt"; readonly t: number; readonly provider: string; readonly model: string }
  | { readonly v: 1; readonly k: "step"; readonly t: number; readonly step: number; readonly changed?: boolean }
  | { readonly v: 1; readonly k: "tool"; readonly t: number; readonly callId: string; readonly name: string; readonly ok: boolean; readonly summary: string; readonly changed?: boolean }
  | {
      readonly v: 1;
      readonly k: "command";
      readonly t: number;
      readonly callId: string;
      /** Redacted, at most 500 chars. */
      readonly command: string;
      /** Identity derived from the redacted command before truncating its display text. */
      readonly identity?: string;
      readonly diskGuard?: boolean;
      readonly exitCode: number | null;
      readonly ms: number;
    }
  | { readonly v: 1; readonly k: "wait"; readonly t: number; readonly until: number; readonly reason: "pace" | "shared-hour" | "bench" | "quota" }
  | { readonly v: 1; readonly k: "note"; readonly t: number; readonly note: "landing" | "repeating" | "markup-leak" }
  | { readonly v: 1; readonly k: "interrupted"; readonly t: number; readonly callIds: readonly string[] }
  | {
      readonly v: 1;
      readonly k: "end";
      readonly t: number;
      readonly reason: EndReason;
      /** The model's last text, redacted, at most 2 KB. Shown only under «La IA dice (freevibe no lo ha comprobado)». */
      readonly modelSays?: string;
    };

/** ~/.freevibe/sandboxes/runner.lock (0600, O_EXCL). One unattended run per machine. */
export interface RunnerLock {
  readonly v: 1;
  readonly runId: string;
  readonly pid: number;
  /** `ps -o lstart= -p <pid>` when the runner started; `jobs stop` signals the pid only if it still matches. */
  readonly pidStartedAt: string;
  readonly hostname: string;
  readonly startedAt: number;
  /** Stale when startedAt is older than the last boot (Date.now() − os.uptime()·1000), the hostname differs, or the pid is gone. */
  readonly bootTimeMs: number;
}

/** Exit codes of `freevibe -p … --sandbox` and `freevibe jobs` (§15.11). 0, 3 and 4 keep their §9 meaning. */
export type SandboxExitCode =
  | 0 /** finished (or started, with --detach) */
  | 1 /** unexpected error; the copy is kept */
  | 2 /** precondition: flags, folder, trust, another run active */
  | 3 /** an action needed approval nobody could give (attended grade) */
  | 4 /** quota did not come back before the deadline */
  | 5 /** sandbox unavailable before start: nothing ran */
  | 6 /** a run limit stopped it: requests, time or no progress */
  | 7 /** sandbox lost mid-run; work kept, resumable */
  | 130 /** stopped by the user */;

/* ───────────────────────── Events for the app (§15.12) ───────────────────────── */

export type SandboxEvent =
  | { readonly kind: "probe-start" }
  | { readonly kind: "probe-done"; readonly ok: boolean; readonly failed?: ProbeItemId }
  /** queued: waiting for the VM-wide command slot (one command container at a time in freevibe's VM). */
  | { readonly kind: "command-container"; readonly state: "queued" | "created" | "started" | "removed" }
  | { readonly kind: "lost"; readonly reason: LostReason }
  | { readonly kind: "budget"; readonly attemptsUsed: number; readonly maxAttempts: number; readonly deadline: number };
