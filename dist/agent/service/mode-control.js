import { nextMode } from "../../app/modes.js";
import { tr } from "../../lib/lang.js";
import { acceptAllCard, fullModeCard } from "./cards.js";
import { acceptAllConsent, autoHostNoticeNeeded, fullConsentNeeded } from "./consent.js";
import { ACCEPT_ALL_SANDBOX_REFUSAL, AUTO_HOST_NOTICE, GRANTS_CLEARED_NOTICE } from "./copy.js";
import { APPLIED } from "./action-result.js";
/** The binding action of the Full and Accept all consents (broker.retarget cancels them by it). */
export const SET_MODE_ACTION = "set-mode";
const CONSENTS = {
    full: { kind: "consent/full-mode", card: fullModeCard },
    "accept-all": { kind: "consent/accept-all", card: acceptAllCard },
};
export function createModeControl(deps) {
    const { port } = deps;
    const announce = () => {
        const mode = port.current();
        if (mode !== undefined && autoHostNoticeNeeded(mode, port.executor(), port.chatOnly)) {
            deps.notice({ kind: "auto-host", text: AUTO_HOST_NOTICE });
        }
    };
    /** §1.4, P44: Manual makes every command ask again, so it clears the session's grants and says so. */
    const clearGrantsFor = (mode) => {
        if (mode === "ask" && port.clearGrants() > 0)
            deps.notice({ kind: "grants-cleared", text: GRANTS_CLEARED_NOTICE });
    };
    const apply = (mode, via, by) => {
        const before = port.current();
        if (before === undefined)
            return { status: "refused", code: "no-session" };
        // §1.5: a Full consent left open must not apply Full after another mode was chosen.
        deps.retarget(mode);
        port.apply(mode);
        deps.applied?.({ from: before, to: mode, via, ...(by !== undefined ? { by: by.kind } : {}) });
        clearGrantsFor(mode);
        if (before !== "auto")
            announce();
        deps.changed();
        return APPLIED;
    };
    /** The sandbox moved the session (left it, or a session opened to enter took its mode): the rules, without the notice. */
    const sandboxApply = (mode) => {
        const before = port.current();
        if (before === undefined)
            return { status: "refused", code: "no-session" };
        // A consent opened before (a Full consent) no longer fits the session where it now runs.
        deps.retarget(mode);
        port.apply(mode);
        deps.applied?.({ from: before, to: mode, via: "sandbox" });
        // Manual on the host (Full drops to it; Manual stays Manual, S3-C1-03): a grant given in the sandbox covered a contained run.
        clearGrantsFor(mode);
        deps.changed();
        return APPLIED;
    };
    const askConsent = (target) => {
        const { kind, card } = CONSENTS[target];
        const opened = deps.open({ kind, scope: deps.scope, lifetime: "ui", card: card(), binding: { action: SET_MODE_ACTION, target } });
        void opened.resolution.then((resolution) => {
            // The binding is checked again: only a confirmed consent for this very mode applies it.
            const confirmed = resolution.by === "client" && resolution.value === "yes" && resolution.binding?.action === SET_MODE_ACTION && resolution.binding.target === target;
            if (!confirmed)
                return;
            try {
                // The session may have entered the sandbox while the card was open (review 2026-12-11): Accept all is for the host only.
                if (target === "accept-all" && acceptAllConsent(port.executor(), port.chatOnly) === "refused")
                    throw new Error(tr(ACCEPT_ALL_SANDBOX_REFUSAL));
                apply(target, "consent", resolution.client);
            }
            catch (error) {
                deps.failed(error, target);
            }
        });
        return { status: "awaiting-consent", promptId: opened.id };
    };
    /** Accept all: refused in a sandbox session for every client; on the host the TUI drew the card itself. */
    const setAcceptAll = (by, via) => {
        const need = acceptAllConsent(port.executor(), port.chatOnly);
        if (need === "refused")
            return { status: "refused", code: "host-only" };
        return need === "needed" && by.kind !== "tui" ? askConsent("accept-all") : apply("accept-all", via, by);
    };
    return {
        setMode(mode, by, via = "menu") {
            if (mode === "accept-all")
                return Promise.resolve(setAcceptAll(by, via));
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
