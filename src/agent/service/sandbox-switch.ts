/**
 * Entering and leaving the sandbox (web spec §7.1, §7.4, S9 "Service": moved from AppController). The
 * switch owns the open sandbox session and the "the mode came from the sandbox" flag; both clients' session
 * builders read the executor from it. Every rule is here, so neither client can skip one:
 *  - nothing changes while an activity runs (a turn, a `!`, compact…): a web route arrives at any time, and
 *    swapping the executor under a running turn would run its next command somewhere else;
 *  - entering runs as the `sandbox-open` activity, so Esc, /abort and Parar cancel a slow VM start; a start
 *    cancelled that way closes what it opened and changes nothing;
 *  - leaving and the network change run as the `sandbox-exit` and `sandbox-network` activities, so a
 *    message sent meanwhile waits in the queue and runs where the switch left the session (S9a-R1-05);
 *    they are not cancellable half-way (Esc during them changes nothing: the switch finishes);
 *  - a session opened first inside the sandbox takes auto-edit unless the user named a mode (openingModeFor);
 *    so does a session the client opened on the host only to enter at once (`firstSession`, the web's
 *    `OpenProjectBody.sandbox`, P87), unless the user picked a mode in that project first (at the resume
 *    question or while the VM started);
 *    that auto-edit does not follow the session back to the host (hostModeAfterSandbox);
 *  - leaving keeps the TUI's order: the handle is cleared first (so the mode rules see the host: Full asks
 *    there), then closed, then the host mode goes through the service's mode rules (retarget, grants cleared
 *    on Manual, S3-C1-03), then the session reopens on the host and the Auto notice is due; after close()
 *    nothing reopens (S3-C1-04);
 *  - the network changes live and fails closed: a refused change keeps the current network.
 */
import type { SavedMode } from "../../app/modes.js";
import { hostModeAfterSandbox } from "../../app/modes.js";
import type { PersistentSandboxResult, SandboxInUse } from "../sandbox/manager.js";
import type { OpenSandboxResult } from "../sandbox/session.js";
import type { SandboxFailure } from "../sandbox/types.js";
import type { PermissionMode } from "../types.js";
import type { ActionResult } from "./action-result.js";
import { ActivityAbortedError, ActivityBusyError, ServiceClosedError } from "./activity.js";

export type SandboxNetwork = "online" | "offline";

/** An open sandbox session (its executor is the copy the agent works in). */
export type OpenSandbox = Extract<OpenSandboxResult, { readonly ok: true }>;

/** What the client does for the switch: reopen its AgentSession on the current executor, and its saved settings. */
export interface SandboxSessionPort {
  /** Reopens the agent session on the executor the switch now says, grants kept. */
  readonly reopen: () => Promise<void>;
  /** The saved default network (app.sandboxNetwork). */
  readonly savedNetwork: () => SandboxNetwork;
  /** The saved mode leaving the sandbox returns to (app.mode). */
  readonly savedMode: () => SavedMode;
  /** The user named a mode for this run (`--mode`): the sandbox's own auto-edit does not apply. */
  readonly explicitMode: () => boolean;
}

/** The service's mode rules the switch goes through (mode-control.ts). */
export interface SandboxModeRules {
  readonly current: () => PermissionMode | undefined;
  /** The bare session mode, for when the rules refuse (a closed service must still not keep Full on the host). */
  readonly applyBare: (mode: PermissionMode) => void;
  readonly leaveSandbox: (mode: PermissionMode) => ActionResult;
  /** The sandbox's own mode for a `firstSession` enter, through the mode rules (absent: that enter keeps the mode). */
  readonly enterSandbox?: (mode: PermissionMode) => ActionResult;
  readonly announce: () => void;
}

export type SwitchRefusal = "chat-only" | "busy" | "closed";

/** The activities leaving and the network change run as. */
export type SwitchActivity = "sandbox-exit" | "sandbox-network";

export type EnterOutcome =
  | { readonly status: "entered"; readonly network: SandboxNetwork; readonly requested: SandboxNetwork }
  | { readonly status: "already"; readonly network: SandboxNetwork }
  | { readonly status: "refused"; readonly reason: SwitchRefusal }
  | { readonly status: "in-use"; readonly inUse: SandboxInUse }
  | { readonly status: "failed"; readonly failure: SandboxFailure }
  | { readonly status: "cancelled" };

export type ExitOutcome =
  | { readonly status: "left"; readonly mode: PermissionMode }
  | { readonly status: "not-open" }
  | { readonly status: "refused"; readonly reason: Exclude<SwitchRefusal, "chat-only"> };

export type NetworkOutcome =
  | { readonly status: "applied"; readonly network: SandboxNetwork }
  | { readonly status: "not-open" }
  | { readonly status: "refused"; readonly reason: "busy" | "closed" }
  /** Fail closed: the sandbox kept its network; the caller must not save the change. */
  | { readonly status: "network-refused"; readonly network: SandboxNetwork; readonly requested: SandboxNetwork };

export interface EnterRequest {
  readonly network?: SandboxNetwork;
  readonly fresh?: boolean;
  /**
   * The session was opened on the host only to enter now (P87, the web's `freevibe --sandbox`): it takes the
   * sandbox's auto-edit like a session opened first inside it. Without it, entering keeps the session's mode.
   */
  readonly firstSession?: boolean;
}

export interface SandboxSwitchDeps {
  readonly chatOnly: boolean;
  readonly port: SandboxSessionPort;
  readonly modes: SandboxModeRules;
  /** An activity runs now (enter, exit and the network wait for it). */
  readonly busy: () => boolean;
  /** The service was closed. */
  readonly closed: () => boolean;
  /** Runs the open as the service's `sandbox-open` activity (its signal is aborted by Esc and close). */
  readonly runOpen: <T>(work: (signal: AbortSignal) => Promise<T>) => Promise<T>;
  /** Runs leaving or the network change as the service's activity of that kind (input waits meanwhile). */
  readonly runSwitch: <T>(kind: SwitchActivity, work: () => Promise<T>) => Promise<T>;
  /** openPersistentSandbox with this project's root, ports and progress events. */
  readonly open: (request: { readonly network: SandboxNetwork; readonly fresh?: boolean; readonly signal: AbortSignal }) => Promise<PersistentSandboxResult | { readonly ok: false; readonly refused: "chat-only" }>;
}

export interface SandboxSwitch {
  /** The open sandbox session, or undefined on the host. */
  current(): OpenSandbox | undefined;
  /** The open sandbox's network, or undefined on the host. */
  network(): SandboxNetwork | undefined;
  enter(request?: EnterRequest): Promise<EnterOutcome>;
  exit(): Promise<ExitOutcome>;
  setNetwork(network: SandboxNetwork): Promise<NetworkOutcome>;
  /** The user picked a mode: it is theirs and survives leaving the sandbox. */
  userChoseMode(): void;
  /** Closes the open sandbox session (the VM stays warm) without reopening anything: park, close, shutdown. */
  shutdown(): Promise<void>;
}

const networkOf = (open: OpenSandbox): SandboxNetwork => (open.networkMode() === "bridge" ? "online" : "offline");
const toEngine = (network: SandboxNetwork): "none" | "bridge" => (network === "online" ? "bridge" : "none");

export function createSandboxSwitch(deps: SandboxSwitchDeps): SandboxSwitch {
  let open: OpenSandbox | undefined;
  /** The session's mode is the auto-edit the sandbox picked by itself, not one the user chose. */
  let modeFromSandbox = false;
  /** The user picked a mode in this project (before the enter, at its resume question, while the VM starts): it wins over a `firstSession` auto-edit. */
  let userPicked = false;

  const refusal = (): SwitchRefusal | undefined => (deps.closed() ? "closed" : deps.busy() ? "busy" : undefined);

  const openAndReopen = async (request: EnterRequest, signal: AbortSignal): Promise<EnterOutcome> => {
    const network = request.network ?? deps.port.savedNetwork();
    const opened = await deps.open({ network, ...(request.fresh === undefined ? {} : { fresh: request.fresh }), signal });
    if (signal.aborted || deps.closed()) {
      if (opened.ok) await opened.close().catch(() => undefined);
      return { status: "cancelled" };
    }
    if (!opened.ok) {
      if ("refused" in opened) return { status: "refused", reason: "chat-only" };
      if ("inUse" in opened) return { status: "in-use", inUse: opened.inUse };
      return { status: "failed", failure: opened.failure };
    }
    const first = deps.modes.current() === undefined;
    open = opened;
    if (first) modeFromSandbox = !deps.port.explicitMode();
    try {
      await deps.port.reopen();
    } catch (error: unknown) {
      // The session still runs where it ran: the switch must not say "sandbox" for it (nothing is left open).
      open = undefined;
      modeFromSandbox = false;
      await opened.close().catch(() => undefined);
      throw error;
    }
    // P87: the session opened on the host for this enter takes the sandbox's auto-edit, as `--sandbox` does.
    if (request.firstSession === true && !first && !userPicked && !deps.port.explicitMode() && deps.modes.enterSandbox !== undefined) {
      // The rules' apply counts as a pick (the service's port says so): this one is the sandbox's own.
      if (deps.modes.enterSandbox("auto-edit").status === "applied") {
        modeFromSandbox = true;
        userPicked = false;
      }
    }
    return { status: "entered", network: networkOf(opened), requested: network };
  };

  const changeNetwork = async (current: OpenSandbox, network: SandboxNetwork): Promise<NetworkOutcome> => {
    if (!(await current.setNetwork(toEngine(network)))) return { status: "network-refused", network: networkOf(current), requested: network };
    // The tools read the network when the session is built (web tools online only).
    await deps.port.reopen();
    return { status: "applied", network: networkOf(current) };
  };

  const leave = async (previous: OpenSandbox): Promise<ExitOutcome> => {
    // Cleared first: the mode rules must see the host (Full asks there), then the VM session closes (kept warm).
    open = undefined;
    await previous.close().catch(() => undefined);
    const current = deps.modes.current() ?? deps.port.savedMode();
    const hostMode = hostModeAfterSandbox(current, { sandboxDefault: modeFromSandbox, saved: deps.port.savedMode() });
    modeFromSandbox = false;
    const left = deps.modes.leaveSandbox(hostMode);
    if (left.status !== "applied") deps.modes.applyBare(hostMode);
    // S3-C1-04: a closed service reopens nothing on the host and announces nothing.
    if (deps.closed() || (left.status === "refused" && left.code === "closed")) return { status: "refused", reason: "closed" };
    await deps.port.reopen();
    deps.modes.announce();
    return { status: "left", mode: hostMode };
  };

  /** A switch as its activity; another activity running (or a closed service) is a refusal, as for enter. */
  const asActivity = async <T>(kind: SwitchActivity, work: () => Promise<T>): Promise<T | { readonly status: "refused"; readonly reason: "busy" | "closed" }> => {
    try {
      return await deps.runSwitch(kind, work);
    } catch (error: unknown) {
      if (error instanceof ActivityBusyError || error instanceof ActivityAbortedError) return { status: "refused", reason: "busy" };
      if (error instanceof ServiceClosedError) return { status: "refused", reason: "closed" };
      throw error;
    }
  };

  return {
    current: () => open,
    network: () => (open === undefined ? undefined : networkOf(open)),
    async enter(request = {}) {
      if (deps.chatOnly) return { status: "refused", reason: "chat-only" };
      const refused = refusal();
      if (refused !== undefined) return { status: "refused", reason: refused };
      if (open !== undefined) return { status: "already", network: networkOf(open) };
      try {
        return await deps.runOpen((signal) => openAndReopen(request, signal));
      } catch (error: unknown) {
        if (error instanceof ActivityBusyError) return { status: "refused", reason: "busy" };
        if (error instanceof ServiceClosedError) return { status: "refused", reason: "closed" };
        if (error instanceof ActivityAbortedError) return { status: "cancelled" };
        throw error;
      }
    },
    async exit() {
      if (open === undefined) return { status: "not-open" };
      if (deps.busy()) return { status: "refused", reason: "busy" };
      return asActivity("sandbox-exit", async (): Promise<ExitOutcome> => (open === undefined ? { status: "not-open" } : leave(open)));
    },
    async setNetwork(network) {
      if (open === undefined) return { status: "not-open" };
      const refused = refusal();
      if (refused === "busy" || refused === "closed") return { status: "refused", reason: refused };
      return asActivity("sandbox-network", async (): Promise<NetworkOutcome> => (open === undefined ? { status: "not-open" } : changeNetwork(open, network)));
    },
    userChoseMode() {
      modeFromSandbox = false;
      userPicked = true;
    },
    async shutdown() {
      const previous = open;
      if (previous === undefined) return;
      open = undefined;
      await previous.close().catch(() => undefined);
      // S3-C1-04: the mode a sandbox allowed never stays on the host (Full drops to Manual); nothing reopens.
      const current = deps.modes.current() ?? deps.port.savedMode();
      const hostMode = hostModeAfterSandbox(current, { sandboxDefault: modeFromSandbox, saved: deps.port.savedMode() });
      modeFromSandbox = false;
      const left = deps.modes.leaveSandbox(hostMode);
      if (left.status !== "applied") deps.modes.applyBare(hostMode);
    },
  };
}
