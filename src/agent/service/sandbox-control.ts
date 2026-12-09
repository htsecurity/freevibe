/**
 * Sandbox control (web spec §1.2 sandbox-control.ts, §7, §7.5). `open` passes the caller's `signal` and the
 * service's `emit` to openPersistentSandbox (§0.2-8), so an Esc or a closed project stops a slow VM start
 * and its progress reaches subscribers as `sandbox-progress`. `apply` (applySandboxCopy) is idle-only and
 * notes the ChangeTracker before the first write and in a `finally` (F2, project-writes.ts). Entering and
 * leaving (S9): the switch (sandbox-switch.ts) owns the open sandbox session and changes the mode only
 * through the service's mode rules.
 */
import {
  applySandboxWorkspace,
  openPersistentSandbox,
  type diffSandboxWorkspace,
  type existingSandboxCopy,
  type resetProjectSandbox,
  type ApplyResult,
  type PersistentSandboxResult,
  type QuietSandboxCopy,
  type SandboxBusy,
} from "../sandbox/manager.js";
import type { SandboxEvent } from "../sandbox/types.js";
import { notingWrites, type WriteTracker } from "./project-writes.js";
import type { Localized } from "./card-spec.js";
import type { OpenPrompt, PromptResolution, PromptScope } from "./prompt-broker.js";
import { createSandboxApply, type ApplyReviewOutcome } from "./sandbox-apply.js";
import { createSandboxCopyActions, type ResetStart, type ResumeQuestion } from "./sandbox-copy-actions.js";
import { createSandboxSwitch, type SandboxModeRules, type SandboxNetwork, type SandboxSessionPort, type SandboxSwitch, type SwitchActivity } from "./sandbox-switch.js";

export type { SandboxNetwork } from "./sandbox-switch.js";

/** Apply was refused because an activity (a turn, a command…) is running (§7.5 step 1). */
export interface ApplyRefused {
  readonly refused: "activity";
}

export type ApplyOutcome = ApplyResult | SandboxBusy | ApplyRefused;

export interface ApplySandboxCopyInput {
  readonly root: string;
  readonly copy: QuietSandboxCopy;
  /** path → sha256 the user reviewed; only those bytes are written. */
  readonly expected: ReadonlyMap<string, string>;
  readonly onlyPaths?: readonly string[];
  readonly changes: WriteTracker;
  /** True while an activity runs: nothing is read or written then. */
  readonly busy: () => boolean;
  /** Seam (tests, the TUI command's deps): the safe write. */
  readonly applyWorkspace?: typeof applySandboxWorkspace;
}

/** Applies the reviewed copy to the project: idle-only, noting before the first write (F2). */
export async function applySandboxCopy(input: ApplySandboxCopyInput): Promise<ApplyOutcome> {
  if (input.busy()) return { refused: "activity" };
  const apply = input.applyWorkspace ?? applySandboxWorkspace;
  return notingWrites(
    input.changes,
    (beforeWrite) => apply(input.root, input.copy, { expected: input.expected, ...(input.onlyPaths ? { onlyPaths: input.onlyPaths } : {}), beforeWrite }),
    (result) => "applied" in result && result.applied.length > 0,
  );
}

export interface SandboxControlDeps {
  readonly root: string;
  readonly chatOnly: boolean;
  readonly gatewayPort: () => number;
  /** SC-15: host ports the sandbox must find closed besides the gateway's (the web app's port). */
  readonly extraClosedPorts?: readonly number[];
  readonly changes: WriteTracker;
  readonly busy: () => boolean;
  /** Sandbox progress for subscribers (`sandbox-progress`). */
  readonly emit: (event: SandboxEvent) => void;
  /** Seams. */
  readonly open?: typeof openPersistentSandbox;
  readonly applyWorkspace?: typeof applySandboxWorkspace;
  readonly existingCopy?: typeof existingSandboxCopy;
  readonly diffCopy?: typeof diffSandboxWorkspace;
  readonly resetCopy?: typeof resetProjectSandbox;
  /** Enter and exit (sandbox-switch.ts): the client's session reopen and saved settings; without it enter is refused. */
  readonly session?: SandboxSessionPort;
  /** The service's mode rules; without them leaving changes no mode. */
  readonly modes?: SandboxModeRules;
  /** The service was closed. */
  readonly closed?: () => boolean;
  /** Runs the open as the service's `sandbox-open` activity. */
  readonly runOpen?: <T>(work: (signal: AbortSignal) => Promise<T>) => Promise<T>;
  /** Runs leaving or the network change as the service's activity of that kind. */
  readonly runSwitch?: <T>(kind: SwitchActivity, work: () => Promise<T>) => Promise<T>;
  /** The review card (§7.5): the service's prompts and info lines; without them the review is refused. */
  readonly prompts?: {
    readonly scope: PromptScope;
    readonly open: (request: OpenPrompt) => { readonly id: string; readonly resolution: Promise<PromptResolution> };
    readonly info: (tone: "ok" | "warn" | "error", text: Localized) => void;
    /** A shown path for an info line, revealed for the wire (detail-reveal.ts revealForWire). */
    readonly reveal?: (text: string) => string;
  };
}

/** What a client gives the service for its sandbox (the service adds the tracker, the activity, events and the mode rules). */
export type SandboxServicePort = Omit<SandboxControlDeps, "changes" | "busy" | "emit" | "modes" | "closed" | "runOpen" | "runSwitch" | "prompts">;

export interface OpenRequest {
  readonly network: SandboxNetwork;
  readonly fresh?: boolean;
  readonly signal?: AbortSignal;
}

export type OpenOutcome = PersistentSandboxResult | { readonly ok: false; readonly refused: "chat-only" };

export interface SandboxControl extends SandboxSwitch {
  open(request: OpenRequest): Promise<OpenOutcome>;
  apply(copy: QuietSandboxCopy, review: { readonly expected: ReadonlyMap<string, string>; readonly onlyPaths?: readonly string[] }): Promise<ApplyOutcome>;
  /** §7.5: reviews the open copy and opens `confirm/sandbox-apply`; the confirmed part is applied when the answer comes. */
  review(): Promise<ApplyReviewOutcome>;
  /** §7.1: entering finds a previous copy and asks whether to keep it (`confirm/sandbox-resume`). */
  askResume(): Promise<ResumeQuestion>;
  /** §7.2 "Empezar de cero": deletes the copy, asking first when unapplied files would be lost. */
  reset(): Promise<ResetStart>;
}

const NO_SESSION: SandboxSessionPort = {
  reopen: async () => undefined, savedNetwork: () => "offline", savedMode: () => "ask", explicitMode: () => false,
};
const NO_MODES: SandboxModeRules = { current: () => undefined, applyBare: () => undefined, leaveSandbox: () => ({ status: "refused", code: "no-session" }), announce: () => undefined };

export function createSandboxControl(deps: SandboxControlDeps): SandboxControl {
  const openSandbox = deps.open ?? openPersistentSandbox;
  const open = async (request: OpenRequest): Promise<OpenOutcome> => {
    if (deps.chatOnly) return { ok: false, refused: "chat-only" };
    return openSandbox({
      projectRoot: deps.root,
      gatewayPort: deps.gatewayPort(),
      ...(deps.extraClosedPorts ? { extraClosedPorts: deps.extraClosedPorts } : {}),
      network: request.network === "online" ? "bridge" : "none",
      ...(request.fresh === undefined ? {} : { fresh: request.fresh }),
      ...(request.signal ? { signal: request.signal } : {}),
      emit: deps.emit,
    });
  };
  const sandboxSwitch = createSandboxSwitch({
    // Without a session port (a bare control) there is nothing to reopen: entering is refused like chat-only.
    chatOnly: deps.chatOnly || deps.session === undefined,
    port: deps.session ?? NO_SESSION,
    modes: deps.modes ?? NO_MODES,
    busy: deps.busy,
    closed: deps.closed ?? (() => false),
    runOpen: deps.runOpen ?? ((work) => work(new AbortController().signal)),
    runSwitch: deps.runSwitch ?? ((_kind, work) => work()),
    open,
  });
  const apply: SandboxControl["apply"] = (copy, review) => applySandboxCopy({
    root: deps.root, copy, expected: review.expected, changes: deps.changes, busy: deps.busy,
    ...(review.onlyPaths ? { onlyPaths: review.onlyPaths } : {}),
    ...(deps.applyWorkspace ? { applyWorkspace: deps.applyWorkspace } : {}),
  });
  const prompts = deps.prompts;
  const applier = prompts === undefined ? undefined : createSandboxApply({
    root: deps.root, scope: prompts.scope, copy: () => sandboxSwitch.current()?.executor, busy: deps.busy, closed: deps.closed ?? (() => false),
    open: prompts.open, apply, info: prompts.info, ...(prompts.reveal ? { reveal: prompts.reveal } : {}),
  });
  const copyActions = prompts === undefined ? undefined : createSandboxCopyActions({
    root: deps.root, scope: prompts.scope, open: prompts.open, info: prompts.info, busy: deps.busy, closed: deps.closed ?? (() => false),
    openCopy: () => sandboxSwitch.current()?.executor.root, exit: () => sandboxSwitch.exit(),
    ...(deps.existingCopy ? { existingCopy: deps.existingCopy } : {}),
    ...(deps.diffCopy ? { diff: deps.diffCopy } : {}),
    ...(deps.resetCopy ? { reset: deps.resetCopy } : {}),
  });
  return {
    ...sandboxSwitch,
    open,
    apply,
    review: () => (applier === undefined ? Promise.resolve({ status: "not-open" }) : applier.review()),
    // Without prompts there is no one to ask: no question, and a reset is refused like a closed service.
    askResume: () => (copyActions === undefined || deps.chatOnly ? Promise.resolve({ status: "none" }) : copyActions.askResume()),
    reset: () => (copyActions === undefined || deps.chatOnly ? Promise.resolve({ status: "refused", reason: "closed" }) : copyActions.reset()),
  };
}
