import { randomUUID } from "node:crypto";
import { RpcFailure } from "../addons/stdio.js";
import { record } from "./limits.js";
/** xAI's ACP extension, not a second concurrent session/prompt. The official
 * unified client can implement this without advertising it by name. Probe its
 * decoder locally, before session/new: no session, text, file or inference.
 * A generic ACP endpoint, timeout or unknown reply is NOT a capability. */
export async function grokCanSteer(peer, init, signal) {
    const caps = init.agentCapabilities;
    if (!record(caps) || !record(caps._meta))
        return false;
    const meta = caps._meta;
    if (typeof meta["x.ai/interject"] === "boolean")
        return meta["x.ai/interject"];
    if (!record(meta["x.ai/capabilities"]))
        return false;
    const probe = AbortSignal.any([signal, AbortSignal.timeout(1000)]);
    try {
        await peer.call("_x.ai/interject", {}, probe);
        return false;
    }
    catch (error) {
        return !probe.aborted && error instanceof RpcFailure && error.code === -32602;
    }
}
/** Scope notifications to the actual client's turn. An echo acknowledges
 * receipt, never execution or incorporation in a model response. */
export function grokSteering(peer, sessionId, signal, ready) {
    let pending;
    const send = async (text) => {
        if (pending || !ready() || signal.aborted || !peer.alive())
            return "refused";
        const receipt = { id: randomUUID(), received: false };
        pending = receipt;
        try {
            const result = await peer.call("_x.ai/interject", {
                sessionId, text, interjectionId: receipt.id,
            }, AbortSignal.any([signal, AbortSignal.timeout(5000)]));
            if (receipt.received)
                return "received";
            return result.status === "queued" ? "sent" : "unknown";
        }
        catch (error) {
            if (receipt.received)
                return "received";
            return error instanceof RpcFailure && (error.code === -32601 || error.code === -32602 || error.code === -32000)
                ? "refused" : "unknown";
        }
        finally {
            pending = undefined;
        }
    };
    return {
        send,
        notify(method, params) {
            if (method === "_x.ai/session/interjection" && params.sessionId === sessionId && pending
                && params.interjectionId === pending.id)
                pending.received = true;
        },
    };
}
