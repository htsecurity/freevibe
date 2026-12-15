import { lookup } from "node:dns/promises";
import { request as http } from "node:http";
import { request as https } from "node:https";
import { pinnedLookup } from "../agent/tools/pinned-fetch.js";
import { isPrivateHost } from "../agent/tools/web.js";
import { record } from "../direct/limits.js";
import { AddonError } from "./skills.js";
import { RpcFailure } from "./stdio.js";
const MAX_RESPONSE = 1_048_576;
const localName = (host) => ["localhost", "127.0.0.1", "::1", "[::1]"].includes(host);
const invalidUrl = () => new AddonError("Usa la URL HTTPS del servidor MCP. En este equipo se admite HTTP con localhost o 127.0.0.1. Quita datos de acceso, parámetros y fragmentos.", "Use the MCP server’s HTTPS URL. Local HTTP is allowed on localhost or 127.0.0.1. Remove credentials, query strings and fragments.");
export function mcpUrl(input) {
    if (!/^https?:\/\/[^/]/iu.test(input) || /[\\\s?#@\p{Cc}\p{Cf}]/u.test(input) || input.length > 650)
        throw invalidUrl();
    let url;
    try {
        url = new URL(input);
    }
    catch {
        throw invalidUrl();
    }
    if (url.port === "0" || url.username || url.password || (!localName(url.hostname) &&
        (url.protocol !== "https:" || isPrivateHost(url.hostname) || /(?:^|\.)xn--/u.test(url.hostname))))
        throw invalidUrl();
    return url;
}
/** One POST is one RPC. End SSE as soon as the matching reply arrives, including a split final frame. */
async function responseBody(res, id) {
    const status = res.statusCode ?? 0;
    if (status === 401 || status === 403)
        throw new AddonError("El servidor ha rechazado el acceso. Comprueba el token y tus permisos.", "The server denied access. Check your token and permissions.");
    if (status !== 400 && (status < 200 || status >= 300))
        throw new RpcFailure(status);
    if (id === undefined) {
        if (status === 400)
            throw new RpcFailure(400);
        return {};
    }
    const mime = res.headers["content-type"]?.split(";")[0]?.trim().toLowerCase();
    const stream = mime === "text/event-stream";
    if (!stream && mime !== "application/json" && status !== 400)
        throw new RpcFailure();
    function decode(input) {
        let reply;
        try {
            reply = JSON.parse(input);
        }
        catch {
            throw new RpcFailure(status === 400 ? 400 : undefined);
        }
        if (!record(reply) || reply.jsonrpc !== "2.0")
            throw new RpcFailure(status === 400 ? 400 : undefined);
        if (record(reply.error) && (reply.id === id || reply.id == null || status === 400)) {
            throw new RpcFailure(typeof reply.error.code === "number" ? reply.error.code : status);
        }
        if (status === 400)
            throw new RpcFailure(400);
        if (reply.id === id && record(reply.result))
            return reply.result;
        return undefined;
    }
    let buffer = "", total = 0;
    res.setEncoding("utf8");
    for await (const chunk of res) {
        const data = String(chunk);
        total += Buffer.byteLength(data);
        if (total > MAX_RESPONSE)
            throw new RpcFailure();
        buffer += data;
        if (stream) {
            let match;
            while ((match = /\r?\n\r?\n/u.exec(buffer))) {
                const part = buffer.slice(0, match.index);
                buffer = buffer.slice(match.index + match[0].length);
                const frame = part.split(/\r?\n/u).filter(l => l.startsWith("data:")).map(l => l.slice(5).trimStart()).join("\n");
                if (frame) {
                    const result = decode(frame);
                    if (result !== undefined)
                        return result;
                }
            }
        }
    }
    const result = !stream && buffer ? decode(buffer) : undefined;
    if (result === undefined)
        throw new RpcFailure(status === 400 ? 400 : undefined);
    return result;
}
/** An explicit, ephemeral configuration. Never forward a bearer header to redirects or a second host. */
export function httpPeer(url, bearer) {
    const local = localName(url.hostname);
    const connect = url.protocol === "https:" ? https : http;
    const resolve = pinnedLookup(name => lookup(name, { all: true }), ip => local ? localName(ip) : !isPrivateHost(ip));
    const controller = new AbortController();
    let seq = 0, session = "", version = "";
    const exchange = async (method, params, signal, id) => {
        const remove = method === "DELETE";
        const json = remove ? "" : JSON.stringify({ jsonrpc: "2.0", id, method, params });
        const proto = record(params._meta) ? params._meta["io.modelcontextprotocol/protocolVersion"] : undefined;
        const headers = { Accept: "application/json, text/event-stream" };
        if (!remove)
            headers["Content-Type"] = "application/json";
        if (bearer)
            headers.Authorization = "Bearer " + bearer;
        if (session)
            headers["Mcp-Session-Id"] = session;
        if (version)
            headers["MCP-Protocol-Version"] = version;
        if (typeof proto === "string") {
            headers["MCP-Protocol-Version"] = proto;
            headers["Mcp-Method"] = method;
            if (method === "tools/call" && typeof params.name === "string")
                headers["Mcp-Name"] = params.name;
        }
        const res = await new Promise((resolveResponse, reject) => {
            const req = connect(url, { method: remove ? "DELETE" : "POST", headers, signal, agent: false, lookup: resolve }, resolveResponse);
            req.on("error", () => reject(new RpcFailure()));
            req.end(json);
        });
        try {
            const reply = await responseBody(res, id);
            if (method === "initialize") {
                const value = res.headers["mcp-session-id"];
                if (value !== undefined && (typeof value !== "string" || !/^[!-~]{1,512}$/u.test(value)))
                    throw new RpcFailure();
                session = value ?? "";
                if (typeof reply.protocolVersion === "string" && /^\d{4}-\d\d-\d\d$/u.test(reply.protocolVersion))
                    version = reply.protocolVersion;
            }
            return reply;
        }
        finally {
            res.destroy();
        }
    };
    let initializing;
    return {
        alive: () => !controller.signal.aborted,
        call: async (method, params, signal) => {
            await initializing;
            return exchange(method, params, AbortSignal.any([signal, controller.signal]), ++seq);
        },
        notify(method, params) {
            initializing = exchange(method, params, AbortSignal.any([controller.signal, AbortSignal.timeout(6000)]));
            void initializing.catch(() => undefined);
        },
        close() {
            if (controller.signal.aborted)
                return;
            controller.abort();
            if (session)
                void exchange("DELETE", {}, AbortSignal.timeout(2500)).catch(() => undefined);
        },
    };
}
