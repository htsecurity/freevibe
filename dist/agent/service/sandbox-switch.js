import { hostModeAfterSandbox } from "../../app/modes.js";
import { ActivityAbortedError, ActivityBusyError, ServiceClosedError } from "./activity.js";
const networkOf = (open) => (open.networkMode() === "bridge" ? "online" : "offline");
const toEngine = (network) => (network === "online" ? "bridge" : "none");
export function createSandboxSwitch(deps) {
    let open;
    /** The session's mode is the auto-edit the sandbox picked by itself, not one the user chose. */
    let modeFromSandbox = false;
    /** The user picked a mode in this project (before the enter, at its resume question, while the VM starts): it wins over a `firstSession` auto-edit. */
    let userPicked = false;
    const refusal = () => (deps.closed() ? "closed" : deps.busy() ? "busy" : undefined);
    const openAndReopen = async (request, signal) => {
        const network = request.network ?? deps.port.savedNetwork();
        const opened = await deps.open({ network, ...(request.fresh === undefined ? {} : { fresh: request.fresh }), signal });
        if (signal.aborted || deps.closed()) {
            if (opened.ok)
                await opened.close().catch(() => undefined);
            return { status: "cancelled" };
        }
        if (!opened.ok) {
            if ("refused" in opened)
                return { status: "refused", reason: "chat-only" };
            if ("inUse" in opened)
                return { status: "in-use", inUse: opened.inUse };
            return { status: "failed", failure: opened.failure };
        }
        const first = deps.modes.current() === undefined;
        open = opened;
        if (first)
            modeFromSandbox = !deps.port.explicitMode();
        try {
            await deps.port.reopen();
        }
        catch (error) {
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
    const changeNetwork = async (current, network) => {
        if (!(await current.setNetwork(toEngine(network))))
            return { status: "network-refused", network: networkOf(current), requested: network };
        // The tools read the network when the session is built (web tools online only).
        await deps.port.reopen();
        return { status: "applied", network: networkOf(current) };
    };
    const leave = async (previous) => {
        // Cleared first: the mode rules must see the host (Full asks there), then the VM session closes (kept warm).
        open = undefined;
        await previous.close().catch(() => undefined);
        const current = deps.modes.current() ?? deps.port.savedMode();
        const hostMode = hostModeAfterSandbox(current, { sandboxDefault: modeFromSandbox, saved: deps.port.savedMode() });
        modeFromSandbox = false;
        const left = deps.modes.leaveSandbox(hostMode);
        if (left.status !== "applied")
            deps.modes.applyBare(hostMode);
        // S3-C1-04: a closed service reopens nothing on the host and announces nothing.
        if (deps.closed() || (left.status === "refused" && left.code === "closed"))
            return { status: "refused", reason: "closed" };
        await deps.port.reopen();
        deps.modes.announce();
        return { status: "left", mode: hostMode };
    };
    /** A switch as its activity; another activity running (or a closed service) is a refusal, as for enter. */
    const asActivity = async (kind, work) => {
        try {
            return await deps.runSwitch(kind, work);
        }
        catch (error) {
            if (error instanceof ActivityBusyError || error instanceof ActivityAbortedError)
                return { status: "refused", reason: "busy" };
            if (error instanceof ServiceClosedError)
                return { status: "refused", reason: "closed" };
            throw error;
        }
    };
    return {
        current: () => open,
        network: () => (open === undefined ? undefined : networkOf(open)),
        async enter(request = {}) {
            if (deps.chatOnly)
                return { status: "refused", reason: "chat-only" };
            const refused = refusal();
            if (refused !== undefined)
                return { status: "refused", reason: refused };
            if (open !== undefined)
                return { status: "already", network: networkOf(open) };
            try {
                return await deps.runOpen((signal) => openAndReopen(request, signal));
            }
            catch (error) {
                if (error instanceof ActivityBusyError)
                    return { status: "refused", reason: "busy" };
                if (error instanceof ServiceClosedError)
                    return { status: "refused", reason: "closed" };
                if (error instanceof ActivityAbortedError)
                    return { status: "cancelled" };
                throw error;
            }
        },
        async exit() {
            if (open === undefined)
                return { status: "not-open" };
            if (deps.busy())
                return { status: "refused", reason: "busy" };
            return asActivity("sandbox-exit", async () => (open === undefined ? { status: "not-open" } : leave(open)));
        },
        async setNetwork(network) {
            if (open === undefined)
                return { status: "not-open" };
            const refused = refusal();
            if (refused === "busy" || refused === "closed")
                return { status: "refused", reason: refused };
            return asActivity("sandbox-network", async () => (open === undefined ? { status: "not-open" } : changeNetwork(open, network)));
        },
        userChoseMode() {
            modeFromSandbox = false;
            userPicked = true;
        },
        async shutdown() {
            const previous = open;
            if (previous === undefined)
                return;
            open = undefined;
            await previous.close().catch(() => undefined);
            // S3-C1-04: the mode a sandbox allowed never stays on the host (Full drops to Manual); nothing reopens.
            const current = deps.modes.current() ?? deps.port.savedMode();
            const hostMode = hostModeAfterSandbox(current, { sandboxDefault: modeFromSandbox, saved: deps.port.savedMode() });
            modeFromSandbox = false;
            const left = deps.modes.leaveSandbox(hostMode);
            if (left.status !== "applied")
                deps.modes.applyBare(hostMode);
        },
    };
}
