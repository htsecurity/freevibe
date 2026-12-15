import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { access, mkdtemp, realpath, rmdir, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, delimiter } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { record } from "../direct/limits.js";
import { checkPlain, AddonError, gone } from "./skills.js";
import { stdioPeer, RpcFailure } from "./stdio.js";
import { httpPeer, mcpUrl } from "./mcp-http.js";
const MODERN = "2026-07-28";
const LEGACY = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const id = z.string().regex(/^[a-f0-9]{32}$/u);
const label = z.string().trim().min(1).max(64).regex(/^[^\t\r\n]+$/u);
export const toolKey = z.string().regex(/^[a-zA-Z0-9_.-]{1,128}$/u);
export const chooseMcp = z.strictObject({ id, tool: toolKey });
export const mcpSpecs = z.discriminatedUnion("type", [
    z.strictObject({ type: z.literal("demo") }),
    z.strictObject({ type: z.literal("http"), name: label, url: z.string().trim().min(1).max(650), token: z.string().regex(/^[a-zA-Z0-9._~+/=-]{1,4096}$/u).optional() }),
    z.strictObject({ type: z.literal("stdio"), name: label, file: z.string().min(1).max(960), args: z.array(z.string().max(800)).max(16) }),
]);
const blocked = () => new AddonError("No se ha iniciado el programa. Usa el archivo ejecutable de confianza y confirma en el escritorio.", "The program was not started. Select a trusted executable and confirm in the desktop app.");
const noTools = () => new AddonError("El servidor responde, pero no ofrece herramientas compatibles.", "The server responded but offered no compatible tools.");
const token = () => randomBytes(16).toString("hex");
async function createPeer(spec, options) {
    const { clean, isLive } = options;
    const name = spec.type === "demo" ? (options.es ? "Pista de prueba" : "Sample court") : spec.name;
    checkPlain(name, clean);
    if (!isLive())
        throw gone();
    if (spec.type === "http") {
        const url = mcpUrl(spec.url);
        checkPlain(decodeURIComponent(url.href), clean);
        const secret = spec.token;
        const redact = text => clean(secret ? text.replaceAll(secret, "[redacted]") : text);
        if (redact(url.href) !== url.href || redact(name) !== name)
            throw blocked();
        return { name, type: spec.type, endpoint: url.href, peer: httpPeer(url, secret), redact };
    }
    let file;
    let args;
    let endpoint;
    if (spec.type === "demo") {
        file = process.execPath;
        args = [fileURLToPath(new URL("../../assets/examples/mcp-reservas.mjs", import.meta.url))];
        endpoint = options.es ? "Ejemplo local · Solo lectura" : "Local sample · Read only";
    }
    else {
        if (!options.approve || !isAbsolute(spec.file) || /^[\\/]{2}/u.test(spec.file) || (process.platform === "win32" && !/^[a-z]:[\\/].*\.exe$/iu.test(spec.file)))
            throw blocked();
        if ([spec.file, ...spec.args].some(value => /\p{Cc}/u.test(value)))
            throw blocked();
        checkPlain([spec.file, ...spec.args].join(" "), clean);
        file = await realpath(spec.file);
        if ((process.platform === "win32" && !/^[a-z]:[\\/].*\.exe$/iu.test(file)) || /[\t\n\r]/u.test(file))
            throw blocked();
        await access(file, constants.X_OK);
        const before = await stat(file);
        if (!before.isFile())
            throw blocked();
        args = spec.args;
        checkPlain(file, clean);
        if (!await options.approve(file, args))
            throw blocked();
        const after = await stat(file);
        if (before.ino !== after.ino || before.mtimeMs !== after.mtimeMs || before.dev !== after.dev)
            throw blocked();
        endpoint = file;
    }
    const cwd = await mkdtemp(join(tmpdir(), "freevibe-mcp-"));
    const cleanup = () => { void rmdir(cwd).catch(() => undefined); };
    if (!isLive()) {
        cleanup();
        throw gone();
    }
    try {
        const peer = stdioPeer({ file, args, cwd, closed: cleanup, env: {
                PATH: [dirname(file), dirname(process.execPath), "/usr/local/bin", "/usr/bin", "/bin"].join(delimiter),
                LANG: "en_US.UTF-8", NO_COLOR: "1",
                ...(process.platform === "win32" ? { SystemRoot: process.env.SystemRoot, TEMP: tmpdir(), TMP: tmpdir() } : {}),
            }, request: async (method) => method === "ping" ? {} : undefined });
        return { name, type: spec.type, endpoint, peer, redact: clean };
    }
    catch (error) {
        cleanup();
        throw error;
    }
}
/** Schemas are supplied to the model as data. Never load a remote ref or run server-defined validators. */
export function simpleJson(value, depth = 0) {
    if (depth > 14)
        return false;
    if (value === null || typeof value === "boolean" || typeof value === "string" || Number.isFinite(value))
        return true;
    if (Array.isArray(value))
        return value.length <= 512 && value.every(item => simpleJson(item, depth + 1));
    return record(value) && Object.keys(value).length <= 256 && Object.entries(value).every(([key, v]) => !["__proto__", "constructor", "prototype", "$dynamicRef"].includes(key) && (key !== "$ref" || typeof v === "string" && v.startsWith("#/")) && simpleJson(v, depth + 1));
}
/** Do not put an explicit credential into an approval card, including nested JSON values.
 * This check is in addition to the session redactor and the check of the JSON as a whole. */
export function publicArguments(args, clean) {
    if (!simpleJson(args))
        return false;
    function safe(value) {
        if (typeof value === "string") {
            if (clean(value) !== value || /(?:[?&](?:access_token|auth|api[-_]?key|token|key|password)=|https?:\/\/[^/\s@]+@)/iu.test(value))
                return false;
            return true;
        }
        if (!value || typeof value !== "object")
            return true;
        return Object.entries(value).every(([key, v]) => !/^(?:apikey|accesstoken|authtoken|sessiontoken|idtoken|refreshtoken|clientsecret|token|password|passwd|secret|privatekey|authorization|proxyauthorization|cookie|setcookie|xapikey|bearer|credentials)$/iu.test(key.replace(/[^\p{L}\d]/gu, ""))
            && safe(v));
    }
    return safe(args);
}
function definitions(rows, clean) {
    if (!Array.isArray(rows) || rows.length > 200)
        throw noTools();
    const found = new Map();
    for (const row of rows) {
        if (!record(row) || !record(row.inputSchema) || row.inputSchema.type !== "object" || !toolKey.safeParse(row.name).success)
            continue;
        const name = String(row.name);
        const description = String(typeof row.description === "string" ? row.description : "").trim().slice(0, 720);
        const parameters = row.inputSchema;
        if (!simpleJson(parameters))
            continue;
        const json = JSON.stringify(parameters);
        if (json.length > 15_000 || found.has(name))
            continue;
        try {
            checkPlain([name, description, json].join("\n"), clean);
        }
        catch {
            continue;
        }
        found.set(name, { name, description, parameters });
    }
    return [...found.values()];
}
export async function connectMcp(spec, options) {
    const { peer, name, endpoint, type, redact } = await createPeer(spec, options);
    const clientInfo = { name: "Freevibe", version: options.version };
    const id = token();
    let version = "", lastCheck = 0;
    let tools = [];
    const meta = { "io.modelcontextprotocol/protocolVersion": MODERN, "io.modelcontextprotocol/clientInfo": clientInfo, "io.modelcontextprotocol/clientCapabilities": {} };
    const alive = () => options.isLive() && peer.alive();
    const call = (method, params, signal) => peer.call(method, version === MODERN ? { ...params, _meta: meta } : params, signal);
    async function handshake() {
        try {
            await peer.call("server/discover", { _meta: meta }, AbortSignal.timeout(4500));
            version = MODERN;
        }
        catch (error) {
            // Only a discovery request is retried in legacy mode. A tool call must never be duplicated.
            if (!(error instanceof RpcFailure) || error.code === -32022 || !alive()
                || (type === "http" && ![400, -32600, -32601, -32602, -32000, -32002].includes(error.code ?? 0)))
                throw error;
            const reply = await peer.call("initialize", { protocolVersion: LEGACY[0], capabilities: {}, clientInfo }, AbortSignal.timeout(8000));
            if (typeof reply.protocolVersion !== "string" || !LEGACY.includes(reply.protocolVersion))
                throw noTools();
            version = reply.protocolVersion;
            peer.notify("notifications/initialized", {});
        }
    }
    async function test() {
        const signal = AbortSignal.timeout(8000);
        const rows = [];
        let cursor;
        for (let i = 0; i < 5; i++) {
            if (!alive())
                throw gone();
            const page = await call("tools/list", cursor ? { cursor } : {}, signal);
            rows.push(...definitions(page.tools, redact));
            if (typeof page.nextCursor !== "string" || !page.nextCursor || page.nextCursor.length > 1024 || rows.length >= 100)
                break;
            cursor = page.nextCursor;
        }
        if (!alive())
            throw gone();
        if (!rows.length)
            throw noTools();
        tools = rows.slice(0, 100);
        lastCheck = Date.now();
    }
    async function invoke(def, args, signal) {
        if (!alive() || !tools.includes(def) || signal.aborted)
            throw gone();
        const reply = await call("tools/call", { name: def.name, arguments: args }, AbortSignal.any([signal, AbortSignal.timeout(25_000)]));
        if (!alive() || signal.aborted)
            throw gone();
        const contents = Array.isArray(reply.content) ? reply.content : [];
        const text = contents.flatMap(item => record(item) && item.type === "text" && typeof item.text === "string" ? [item.text] : []).join("\n")
            || (record(reply.structuredContent) ? JSON.stringify(reply.structuredContent) : "");
        const clean = redact(text).slice(0, 16_000);
        return { text: clean || "No text result.", ok: reply.isError !== true };
    }
    try {
        await handshake();
        await test();
    }
    catch (e) {
        peer.close();
        throw e;
    }
    return {
        id, name, type, endpoint, last: () => lastCheck, alive, test, invoke, close: peer.close,
        resolve: (key) => tools.find(t => t.name === key),
        view: () => ({ id, name, endpoint, type, version, lastCheck, tools: tools.map(t => ({ name: t.name, description: t.description })) }),
    };
}
