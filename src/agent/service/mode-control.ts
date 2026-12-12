import { nextMode } from "../../app/modes.js";
import { tr } from "../../lib/lang.js";
import type { PermissionMode } from "../types.js";
import type { CardSpec } from "./card-spec.js";
import { acceptAllCard, fullModeCard } from "./cards.js";
import { acceptAllConsent, autoHostNoticeNeeded, fullConsentNeeded, type ExecutorKind } from "./consent.js";
import { ACCEPT_ALL_SANDBOX_REFUSAL, AUTO_HOST_NOTICE, GRANTS_CLEARED_NOTICE } from "./copy.js";
import { APPLIED, type ActionResult } from "./action-result.js";
import type { ClientRef, OpenPrompt, PromptKind, PromptResolution, PromptScope } from "./prompt-broker.js";
import type { ServiceNotice } from "./service-event.js";

/**
 * The only path to change the session's permission mode (web spec §1.4 setMode/cycleMode, §1.6): Full on
 * the host needs `consent/full-mode` (Cancel preselected); Shift+Tab's cycle (`nextMode`: Preguntar, Editar sin
 * preguntar, Solo planear) never reaches Auto, Full or Accept all; every
 * path into Manual clears the session's command grants and emits `notice grants-cleared` (P44); Auto
 * outside the sandbox emits `notice auto-host` every time it is turned on, and at startup and after
 * leaving the sandbox (announce). The in-process TUI draws the same card with its own dialog before it
 * calls (commands/mode.ts confirmFull; like the broker's 425 exemption, a TUI answer is the user at the
 * keyboard), so its Full applies at once; any other client gets the broker prompt. Leaving the sandbox
 * (leaveSandbox) goes through the same rules (S3 amendment): retarget, grants cleared on entering Manual,
 * status; it does not announce, because the caller announces once after reopening on the host.
 * Accept all (spec 2026-12-11) follows Full's rules with its own `consent/accept-all` card (danger tone),
 * asked every time on the host, from Full too; a sandbox session refuses it (`host-only`) for every client.
 */

/** The session the modes apply to (the client keeps the AgentSession today: AppController). */
export interface ModePort {
  /** The session's mode, or undefined before a session is open. */
  current(): PermissionMode | undefined;
  /** Sets a mode the user chose (it survives leaving the sandbox). */
  apply(mode: PermissionMode): void;
  executor(): ExecutorKind;
  readonly chatOnly: boolean;
  /** Clears the session's command grants ("Sí durante esta sesión"); returns how many there were. */
  clearGrants(): number;
}

export type { ActionResult } from "./action-result.js";

/** How a mode change came (SC-18's audit line): the composer menu, a typed /modo, Shift+Tab, a confirmed Full consent, leaving the sandbox. */
export type ModeChangeVia = "menu" | "slash" | "cycle" | "consent" | "sandbox";

/** An applied mode change, for the web's audit log (S6-R1-02). */
export interface ModeChange {
  readonly from: PermissionMode;
  readonly to: PermissionMode;
  readonly via: ModeChangeVia;
  /** Which kind of client asked, when known. */
  readonly by?: ClientRef["kind"];
}

/** The binding action of the Full and Accept all consents (broker.retarget cancels them by it). */
export const SET_MODE_ACTION = "set-mode";

/** The modes a remote client reaches on the host only through their own consent card. */
export type ConsentedMode = "full" | "accept-all";

const CONSENTS: Readonly<Record<ConsentedMode, { readonly kind: PromptKind; readonly card: () => CardSpec }>> = {
  full: { kind: "consent/full-mode", card: fullModeCard },
  "accept-all": { kind: "consent/accept-all", card: acceptAllCard },
};

/** A broker prompt opened for a consent: its id at once, its answer later. */
export interface OpenedConsent {
  readonly id: string;
  readonly resolution: Promise<PromptResolution>;
}

export interface ModeControlDeps {
  readonly port: ModePort;
  readonly scope: PromptScope;
  readonly open: (request: OpenPrompt) => OpenedConsent;
  readonly notice: (notice: ServiceNotice) => void;
  /** Cancels the open set-mode consents whose mode is not `target` (broker.retarget in this scope). */
  readonly retarget: (target: PermissionMode) => void;
  /** The mode changed: clients refresh the status. */
  readonly changed: () => void;
  /** A confirmed Full or Accept all consent's switch failed: the clients are told (never an unhandled rejection). */
  readonly failed: (error: unknown, mode: ConsentedMode) => void;
  /** Every applied change (the web writes the audit line); never called for a refused or awaiting one. */
  readonly applied?: (change: ModeChange) => void;
}

export interface ModeControl {
  /** Full on the host for a remote client: `awaiting-consent` at once; Full applies when "yes" comes. */
  setMode(mode: PermissionMode, by: ClientRef, via?: "menu" | "slash"): Promise<ActionResult>;
  cycleMode(by?: ClientRef): ActionResult;
  /** Startup and leaving the sandbox: the Auto notice when the session is in Auto on the host. */
  announce(): void;
  /** The sandbox closed: the session takes `mode` on the host (hostModeAfterSandbox) through the mode rules, without the notice. */
  leaveSandbox(mode: PermissionMode): ActionResult;
  /** A session opened only to enter the sandbox takes the sandbox's own mode (P87), through the same rules. */
  enterSandbox(mode: PermissionMode): ActionResult;
}

export function createModeControl(deps: ModeControlDeps): ModeControl {
  const { port } = deps;
  const announce = (): void => {
    const mode = port.current();
    if (mode !== undefined && autoHostNoticeNeeded(mode, port.executor(), port.chatOnly)) {
      deps.notice({ kind: "auto-host", text: AUTO_HOST_NOTICE });
    }
  };
  /** §1.4, P44: Manual makes every command ask again, so it clears the session's grants and says so. */
  const clearGrantsFor = (mode: PermissionMode): void => {
    if (mode === "ask" && port.clearGrants() > 0) deps.notice({ kind: "grants-cleared", text: GRANTS_CLEARED_NOTICE });
  };
  const apply = (mode: PermissionMode, via: ModeChangeVia, by?: ClientRef): ActionResult => {
    const before = port.current();
    if (before === undefined) return { status: "refused", code: "no-session" };
    // §1.5: a Full consent left open must not apply Full after another mode was chosen.
    deps.retarget(mode);
    port.apply(mode);
    deps.applied?.({ from: before, to: mode, via, ...(by !== undefined ? { by: by.kind } : {}) });
    clearGrantsFor(mode);
    if (before !== "auto") announce();
    deps.changed();
    return APPLIED;
  };
  /** The sandbox moved the session (left it, or a session opened to enter took its mode): the rules, without the notice. */
  const sandboxApply = (mode: PermissionMode): ActionResult => {
    const before = port.current();
    if (before === undefined) return { status: "refused", code: "no-session" };
    // A consent opened before (a Full consent) no longer fits the session where it now runs.
    deps.retarget(mode);
    port.apply(mode);
    deps.applied?.({ from: before, to: mode, via: "sandbox" });
    // Manual on the host (Full drops to it; Manual stays Manual, S3-C1-03): a grant given in the sandbox covered a contained run.
    clearGrantsFor(mode);
    deps.changed();
    return APPLIED;
  };
  const askConsent = (target: ConsentedMode): ActionResult => {
    const { kind, card } = CONSENTS[target];
    const opened = deps.open({ kind, scope: deps.scope, lifetime: "ui", card: card(), binding: { action: SET_MODE_ACTION, target } });
    void opened.resolution.then((resolution) => {
      // The binding is checked again: only a confirmed consent for this very mode applies it.
      const confirmed = resolution.by === "client" && resolution.value === "yes" && resolution.binding?.action === SET_MODE_ACTION && resolution.binding.target === target;
      if (!confirmed) return;
      try {
        // The session may have entered the sandbox while the card was open (review 2026-12-11): Accept all is for the host only.
        if (target === "accept-all" && acceptAllConsent(port.executor(), port.chatOnly) === "refused") throw new Error(tr(ACCEPT_ALL_SANDBOX_REFUSAL));
        apply(target, "consent", resolution.client);
      } catch (error: unknown) {
        deps.failed(error, target);
      }
    });
    return { status: "awaiting-consent", promptId: opened.id };
  };
  /** Accept all: refused in a sandbox session for every client; on the host the TUI drew the card itself. */
  const setAcceptAll = (by: ClientRef, via: "menu" | "slash"): ActionResult => {
    const need = acceptAllConsent(port.executor(), port.chatOnly);
    if (need === "refused") return { status: "refused", code: "host-only" };
    return need === "needed" && by.kind !== "tui" ? askConsent("accept-all") : apply("accept-all", via, by);
  };
  return {
    setMode(mode, by, via = "menu") {
      if (mode === "accept-all") return Promise.resolve(setAcceptAll(by, via));
      const needsConsent = mode === "full" && by.kind !== "tui" && fullConsentNeeded(port.executor(), port.chatOnly);
      return Promise.resolve(needsConsent ? askConsent("full") : apply(mode, via, by));
    },
    cycleMode(by) {
      const mode = port.current();
      return mode === undefined ? { status: "refused", code: "no-session" } : apply(nextMode(mode), "cycle", by);
    },
    announce,
    leaveSandbox: (mode) => sandboxApply(mode),
    enterSandbox: (mode) => sandboxApply(mode),
  };
}
