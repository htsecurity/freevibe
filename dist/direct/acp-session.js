import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { VERSION } from "../version.js";
import { isInsideRoot } from "../agent/fs/confine.js";
import { checkPlain } from "../addons/skills.js";
import { publicArguments } from "../addons/mcp.js";
import { RpcFailure, stdioPeer } from "../addons/stdio.js";
import { acpName, needsAcpModel } from "./acp-types.js";
import { acpAccess, acpPath } from "./acp-client.js";
import { AcpUnavailable, configureAcp } from "./acp-models.js";
import { record } from "./limits.js";
import { clientEnv } from "./process.js";
import { openCodeProfile } from "./opencode.js";
import { acpWindow } from "./turn-meter.js";
import { grokCanSteer, grokSteering } from "./grok-steering.js";
const cancel = { outcome: { outcome: "cancelled" } };
export async function permission(plan, params, actions, valid) {
    const { toolCall: tool, options } = params;
    if (!record(tool) || !Array.isArray(options) || !valid())
        return cancel;
    const pick = (kind) => options.filter(record).find(o => o.kind === kind && typeof o.optionId === "string" && o.optionId.length <= 128)?.optionId;
    const allow = pick("allow_once"), reject = pick("reject_once");
    const deny = reject ? { outcome: { outcome: "selected", optionId: reject } } : cancel;
    if (!allow || !options.every(record) || options.filter(o => o.optionId === allow).length !== 1
        || (reject && options.filter(o => o.optionId === reject).length !== 1))
        return cancel;
    // Never authorize an opaque action from its human-friendly title alone.
    if (!record(tool.rawInput) || Object.keys(tool.rawInput).length === 0 || !publicArguments(tool.rawInput, actions.redact))
        return deny;
    const title = typeof tool.title === "string" ? tool.title : "";
    const args = JSON.stringify(tool.rawInput);
    if (!title.trim() || title.length > 200 || Buffer.byteLength(args) > 8192)
        return deny;
    try {
        checkPlain(title + " " + args, actions.redact);
        if (!await plan.enabled() || !valid())
            return deny;
        const name = acpName(plan.who);
        plan.work?.({ type: "permission" });
        const decision = await actions.ask({
            kind: "mcp", protocol: "acp", server: name, endpoint: "ACP · " + name, tool: title, arguments: args,
            requestedBy: { provider: plan.who, model: plan.model ?? "default" },
        });
        const permitted = decision.kind === "allow" && await plan.enabled() && valid();
        if (valid())
            plan.work?.({ type: permitted ? "allowed" : "declined" });
        if (permitted)
            return { outcome: { outcome: "selected", optionId: allow } };
    }
    catch { /* Deny even if the client or session goes away while waiting. */ }
    return deny;
}
function launch(file, who) {
    const env = clientEnv(file);
    switch (who) {
        case "agy": return { args: ["acp", "--disable-telemetry"], env };
        case "grok": return { args: ["--no-auto-update", "--permission-mode", "default", "agent", "stdio"], env };
        case "muse": return { args: ["acp", "--no-session-log"], env };
        case "opencode": {
            const { mode, env: profile } = openCodeProfile();
            return { args: ["acp"], env: { ...env, ...profile }, mode };
        }
    }
}
async function start(peer, cwd, plan, signal, mode) {
    const init = await peer.call("initialize", { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: "Freevibe", version: VERSION } }, signal);
    if (init.protocolVersion !== 1 || !await plan.enabled())
        throw new AcpUnavailable("client");
    const prompts = record(init.agentCapabilities) ? init.agentCapabilities.promptCapabilities : undefined;
    const images = record(prompts) && prompts.image === true;
    if (plan.images?.length && !images)
        throw new AcpUnavailable("images");
    const steerable = plan.who === "grok" && !!plan.steer && await grokCanSteer(peer, init, signal);
    const info = await peer.call("session/new", { cwd, mcpServers: [] }, signal);
    if (typeof info.sessionId !== "string" || !info.sessionId || info.sessionId.length > 512)
        throw new AcpUnavailable("client");
    const id = info.sessionId;
    // OpenCode records a session even for a catalog lookup. Its optional close
    // capability discards unused sessions without deleting existing chats.
    const caps = record(init.agentCapabilities) ? init.agentCapabilities.sessionCapabilities : undefined;
    const closeUnused = plan.who === "opencode" && record(caps) && record(caps.close)
        ? async () => {
            if (peer.alive() && !signal.aborted)
                await peer.call("session/close", { sessionId: id }, AbortSignal.any([signal, AbortSignal.timeout(1500)])).catch(() => undefined);
        }
        : undefined;
    try {
        const settings = await configureAcp(peer, info, plan, signal, mode);
        return { settings: images ? { ...settings, images: true } : settings, id, closeUnused, steerable };
    }
    catch (error) {
        await closeUnused?.();
        throw error;
    }
}
async function clientFor(plan, root, signal) {
    if (signal.aborted || !await plan.enabled() || await realpath(root) !== root)
        throw new AcpUnavailable("access");
    const file = await acpPath(plan.who, root);
    if (!file || await acpAccess(plan.who, root, signal) !== "ready" || !await plan.enabled() || await acpPath(plan.who, root) !== file)
        throw new AcpUnavailable("access");
    return file;
}
/** Listing models is an explicit action. Use an empty folder and never open a real project or send a prompt. */
export async function acpCatalog(plan, root) {
    const signal = AbortSignal.timeout(35_000);
    const file = await clientFor(plan, root, signal);
    const temp = await mkdtemp(join(tmpdir(), "fv-catalog-"));
    try {
        const cwd = await realpath(temp);
        if (isInsideRoot(root, cwd))
            throw new AcpUnavailable("access");
        const { args, env, mode } = launch(file, plan.who);
        const peer = stdioPeer({ file, args, cwd, env, request: async (method) => method === "session/request_permission" ? cancel : undefined });
        try {
            const session = await start(peer, cwd, plan, signal, mode);
            if (session.closeUnused)
                await session.closeUnused();
            else
                peer.notify("session/cancel", { sessionId: session.id });
            return session.settings;
        }
        finally {
            peer.close();
        }
    }
    finally {
        await rm(temp, { recursive: true, force: true });
    }
}
export async function acpTurn(plan, root, packet, abort, actions) {
    if (needsAcpModel(plan.who) && !plan.model)
        throw new AcpUnavailable("model");
    const begin = AbortSignal.any([abort, AbortSignal.timeout(42_000)]);
    const file = await clientFor(plan, root, begin);
    if (begin.aborted || !packet.trim() || packet.length > 240_000)
        throw new AcpUnavailable("oversize");
    const signal = AbortSignal.any([abort, AbortSignal.timeout(30 * 60_000)]);
    let active = "", text = "", busy = false, tooLarge = false, separate = false;
    let steering;
    const endMessage = () => {
        if (!text || separate || tooLarge)
            return;
        separate = true;
        actions.boundary?.();
    };
    const { args, env, mode } = launch(file, plan.who);
    const peer = stdioPeer({
        file, args, cwd: root, env, imagePrompt: !!plan.images?.length,
        notification(method, params) {
            if (active && method === "_x.ai/session/interjection")
                return steering?.notify(method, params);
            if (!active || method !== "session/update" || params.sessionId !== active || !record(params.update))
                return;
            const update = params.update;
            // OpenCode forwards child output on the parent's session. Never merge
            // private child messages or reasoning into the visible answer.
            if (plan.who === "opencode" && record(update._meta) && update._meta["opencode/child-session"])
                return;
            const context = acpWindow(update);
            if (context)
                plan.work?.({ type: "meter", context });
            if (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") {
                if (update.sessionUpdate === "tool_call")
                    endMessage();
                // Only forward the known ACP envelope. An arbitrary "type" cannot claim a mode or a child.
                plan.work?.({ ...update, type: "acp-tool" });
            }
            if (update.sessionUpdate === "plan" && Array.isArray(update.entries) && update.entries.length) {
                endMessage();
                plan.work?.({ type: "plan" });
            }
            if (update.sessionUpdate !== "agent_message_chunk" || !record(update.content) || update.content.type !== "text" || typeof update.content.text !== "string")
                return;
            if (!update.content.text)
                return;
            // Only a signal goes to the activity board. Text has its own protected stream.
            plan.work?.({ type: "message" });
            if (separate && !text.endsWith("\n") && !update.content.text.startsWith("\n"))
                text += "\n\n";
            separate = false;
            text += update.content.text;
            if (text.length > 360_000) {
                tooLarge = true;
                peer.close();
                return;
            }
            actions.emit(text);
        },
        async request(method, params) {
            if (method !== "session/request_permission")
                return undefined;
            const valid = () => !!active && peer.alive() && params.sessionId === active && !signal.aborted;
            if (!valid() || busy)
                return cancel;
            endMessage();
            busy = true;
            try {
                return await permission(plan, params, actions, valid);
            }
            finally {
                busy = false;
            }
        },
    });
    const stop = () => { if (active)
        peer.notify("session/cancel", { sessionId: active }); };
    signal.addEventListener("abort", stop, { once: true });
    try {
        const { id, settings, closeUnused, steerable } = await start(peer, root, plan, begin, mode);
        if (!await plan.enabled() || signal.aborted || !peer.alive() || await acpPath(plan.who, root) !== file) {
            await closeUnused?.();
            throw new AcpUnavailable("access");
        }
        active = id;
        plan.work?.({ type: "request-start", chars: packet.length });
        const parts = plan.images?.map(({ mime, data }) => ({ type: "image", mimeType: mime, data })) ?? [];
        const response = peer.call("session/prompt", { sessionId: id, prompt: [{ type: "text", text: packet }, ...parts] }, signal);
        if (steerable && !signal.aborted && peer.alive()) {
            steering = grokSteering(peer, id, signal, () => active === id && !busy);
            plan.steer?.(steering.send);
        }
        const result = await response.finally(() => {
            active = "";
            if (steering)
                plan.steer?.(undefined);
        });
        if (result.stopReason !== "end_turn" || busy || !text.trim() || signal.aborted || !await plan.enabled()) {
            const reason = typeof result.stopReason === "string" && ["max_tokens", "max_turn_requests", "refusal", "cancelled"].includes(result.stopReason) ? result.stopReason :
                busy ? "permission" : result.stopReason === "end_turn" && !text.trim() ? "empty" : "incomplete";
            if (!abort.aborted)
                plan.work?.({ type: "problem", reason });
            throw new AcpUnavailable("incomplete");
        }
        const u = result.usage;
        const isCount = (v) => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
        const usage = record(u) && isCount(u.inputTokens) && isCount(u.outputTokens) ? { prompt: u.inputTokens, completion: u.outputTokens } : undefined;
        return { text: actions.redact(text), settings, usage };
    }
    catch (e) {
        if (tooLarge)
            throw new AcpUnavailable("oversize");
        if (!abort.aborted) {
            if (signal.aborted || (!active && begin.aborted))
                plan.work?.({ type: "timed-out" });
            else if (!peer.alive())
                plan.work?.({ type: "lost" });
        }
        if (e instanceof RpcFailure && e.code === -32000)
            throw new AcpUnavailable("access");
        throw e;
    }
    finally {
        signal.removeEventListener("abort", stop);
        active = "";
        peer.close();
    }
}
