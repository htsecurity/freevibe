/**
 * Sandbox control (web spec §1.2 sandbox-control.ts, §7, §7.5). `open` passes the caller's `signal` and the
 * service's `emit` to openPersistentSandbox (§0.2-8), so an Esc or a closed project stops a slow VM start
 * and its progress reaches subscribers as `sandbox-progress`. `apply` (applySandboxCopy) is idle-only and
 * notes the ChangeTracker before the first write and in a `finally` (F2, project-writes.ts). Entering and
 * leaving (S9): the switch (sandbox-switch.ts) owns the open sandbox session and changes the mode only
 * through the service's mode rules.
 */
import { applySandboxWorkspace, openPersistentSandbox, } from "../sandbox/manager.js";
import { notingWrites } from "./project-writes.js";
import { createSandboxApply } from "./sandbox-apply.js";
import { createSandboxCopyActions } from "./sandbox-copy-actions.js";
import { createSandboxSwitch } from "./sandbox-switch.js";
/** Applies the reviewed copy to the project: idle-only, noting before the first write (F2). */
export async function applySandboxCopy(input) {
    if (input.busy())
        return { refused: "activity" };
    const apply = input.applyWorkspace ?? applySandboxWorkspace;
    return notingWrites(input.changes, (beforeWrite) => apply(input.root, input.copy, { expected: input.expected, ...(input.onlyPaths ? { onlyPaths: input.onlyPaths } : {}), beforeWrite }), (result) => "applied" in result && result.applied.length > 0);
}
const NO_SESSION = {
    reopen: async () => undefined, savedNetwork: () => "offline", savedMode: () => "ask", explicitMode: () => false,
};
const NO_MODES = { current: () => undefined, applyBare: () => undefined, leaveSandbox: () => ({ status: "refused", code: "no-session" }), announce: () => undefined };
export function createSandboxControl(deps) {
    const openSandbox = deps.open ?? openPersistentSandbox;
    const open = async (request) => {
        if (deps.chatOnly)
            return { ok: false, refused: "chat-only" };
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
    const apply = (copy, review) => applySandboxCopy({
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
