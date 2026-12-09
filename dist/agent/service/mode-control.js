import { nextMode } from "../../app/modes.js";
import { fullModeCard } from "./cards.js";
import { autoHostNoticeNeeded, fullConsentNeeded } from "./consent.js";
import { AUTO_HOST_NOTICE, GRANTS_CLEARED_NOTICE } from "./copy.js";
import { APPLIED } from "./action-result.js";
/** The binding action of the Full consent (broker.retarget cancels it by it). */
export const SET_MODE_ACTION = "set-mode";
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
    const askConsent = () => {
        const opened = deps.open({
            kind: "consent/full-mode", scope: deps.scope, lifetime: "ui", card: fullModeCard(), binding: { action: SET_MODE_ACTION, target: "full" },
        });
        void opened.resolution.then((resolution) => {
            // The binding is checked again: only a confirmed Full consent applies Full.
            const confirmed = resolution.by === "client" && resolution.value === "yes" && resolution.binding?.action === SET_MODE_ACTION && resolution.binding.target === "full";
            if (!confirmed)
                return;
            try {
                apply("full", "consent", resolution.client);
            }
            catch (error) {
                deps.failed(error);
            }
        });
        return { status: "awaiting-consent", promptId: opened.id };
    };
    return {
        setMode(mode, by, via = "menu") {
            const needsConsent = mode === "full" && by.kind !== "tui" && fullConsentNeeded(port.executor(), port.chatOnly);
            return Promise.resolve(needsConsent ? askConsent() : apply(mode, via, by));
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
