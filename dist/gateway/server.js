import { createServer } from "node:http";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { appOrigin, bindHost, gatewayBaseUrl } from "../lib/config.js";
import { bindLoopbacks, closeServer } from "./bind.js";
import { Cooldowns } from "./cooldown.js";
import { routeChat, sendJson, openAiError } from "./router.js";
import { createResponsesHandler } from "./responses.js";
import { checkHost, checkOrigin, isExtraOrigin, presentedToken, tokenMatches } from "./security.js";
import { randomToken } from "../web/auth.js";
import { createWebStatic, isWorkerScriptRequest, serveNoopWorker, STATIC_PREFIX } from "../web/static.js";
import { buildStatus, listModelIds } from "./status.js";
import { UsageStore } from "./usage.js";
export const MAX_BODY_BYTES = 32 * 1024 * 1024;
class HttpError extends Error {
    status;
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}
/** The fonts the shell's styles use, served at /assets/fonts/ (SC-8: "today's fonts"). */
export function dashboardFontsDir() {
    const here = dirname(fileURLToPath(import.meta.url));
    return join(here, "..", "..", "assets", "dashboard", "fonts");
}
const FONT_ROUTE_PREFIX = "/assets/fonts/";
const FONT_CACHE_SECONDS = 86_400;
/** File names the font route may serve: exactly the .woff2 files shipped in assets/dashboard/fonts. */
async function readFontAllowList(dir) {
    try {
        const names = await readdir(dir);
        return new Set(names.filter((name) => name.endsWith(".woff2")));
    }
    catch {
        return new Set();
    }
}
function isPlainFileName(name) {
    return name.length > 0 && !name.includes("/") && !name.includes("\\") && !name.includes("..");
}
async function readBody(req, limit) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        size += buffer.byteLength;
        if (size > limit)
            throw new HttpError(413, `Request body is larger than ${Math.round(limit / 1024 / 1024)} MB.`);
        chunks.push(buffer);
    }
    return Buffer.concat(chunks).toString("utf8");
}
function parseJsonObject(text) {
    let parsed;
    try {
        parsed = JSON.parse(text);
    }
    catch {
        throw new HttpError(400, "Request body must be JSON.");
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        throw new HttpError(400, "Request body must be a JSON object.");
    }
    return parsed;
}
function parseChatBody(text) {
    const record = parseJsonObject(text);
    if (!Array.isArray(record.messages) || record.messages.length === 0) {
        throw new HttpError(400, "\"messages\" must be a non-empty array.");
    }
    if (record.model !== undefined && typeof record.model !== "string") {
        throw new HttpError(400, "\"model\" must be a string.");
    }
    return record;
}
/** Aborts when the tool disconnects before the answer is finished. */
function clientSignalFor(res) {
    const controller = new AbortController();
    res.on("close", () => {
        if (!res.writableFinished)
            controller.abort();
    });
    return controller.signal;
}
/** Web spec §3.2 step 1: on every response. */
function baseSecurityHeaders(res) {
    res.setHeader("x-content-type-options", "nosniff");
    res.setHeader("referrer-policy", "no-referrer");
    res.setHeader("x-frame-options", "DENY");
    res.setHeader("cross-origin-opener-policy", "same-origin");
    res.setHeader("cross-origin-resource-policy", "same-origin");
    res.setHeader("permissions-policy", "camera=(), microphone=(), geolocation=(), usb=()");
}
/** `/app` and everything under it (not `/apps`). */
function isAppPath(path) {
    return path === "/app" || path.startsWith("/app/");
}
function corsHeaders(origin) {
    return {
        "access-control-allow-origin": origin,
        "access-control-allow-headers": "authorization, content-type, x-api-key",
        "access-control-allow-methods": "GET, POST, OPTIONS",
        "access-control-max-age": "600",
        vary: "Origin",
    };
}
/** `/v1` and everything under it (not `/v1x`). */
function isV1Path(path) {
    return path === "/v1" || path.startsWith("/v1/");
}
/**
 * F10: receiving one request may take at most 120 s (Node checks only until the request is read, so
 * streamed answers run as long as they need), headers 30 s, and at most 256 open connections.
 */
export const REQUEST_TIMEOUT_MS = 120_000;
export const HEADERS_TIMEOUT_MS = 30_000;
export const MAX_CONNECTIONS = 256;
function applyServerLimits(server) {
    server.requestTimeout = REQUEST_TIMEOUT_MS;
    server.headersTimeout = HEADERS_TIMEOUT_MS;
    server.keepAliveTimeout = 30_000;
    server.maxConnections = MAX_CONNECTIONS;
}
export function createGatewayServer(options) {
    const clock = options.clock ?? Date.now;
    const cooldowns = new Cooldowns(clock);
    const usage = new UsageStore(options.usagePath, clock, options.usageSource ?? "daemon");
    const log = options.log ?? ((line) => console.log(`[${new Date(clock()).toLocaleTimeString()}] ${line}`));
    const contextFrom = (next) => ({
        catalog: next.catalog,
        // The running gateway keeps its own address and token (serve's --port, the token holder).
        config: { ...next.config, host: options.config.host, port: options.config.port, token: options.config.token },
        keys: next.keys,
        aliasesOnly: options.aliasesOnly ?? false,
        ...(options.sessionRoutes ? { sessionRoutes: options.sessionRoutes } : {}),
        ...(next.otherUserLocal !== undefined ? { otherUserLocal: next.otherUserLocal } : {}),
    });
    const ctx = {
        catalog: options.catalog, config: options.config, keys: options.keys, aliasesOnly: options.aliasesOnly ?? false,
        ...(options.sessionRoutes ? { sessionRoutes: options.sessionRoutes } : {}),
    };
    const deps = {
        ctx,
        cooldowns,
        usage,
        fetchImpl: options.fetchImpl ?? ((input, init) => fetch(input, init)),
        clock,
        log,
        ...(options.headersTimeoutMs ? { headersTimeoutMs: options.headersTimeoutMs } : {}),
        ...(options.firstDataTimeoutMs ? { firstDataTimeoutMs: options.firstDataTimeoutMs } : {}),
        ...(options.patientFirstDataMaxMs ? { patientFirstDataMaxMs: options.patientFirstDataMaxMs } : {}),
        ...(options.reasoningEfforts ? { reasoningEfforts: options.reasoningEfforts } : {}),
        ...(options.anthropicCapabilities ? { anthropicCapabilities: options.anthropicCapabilities } : {}),
    };
    // R11: one immutable routing state, read once per request, so a reload never changes a request mid-way.
    let routing = { ctx, deps, handleResponses: createResponsesHandler(deps) };
    const reload = (next) => {
        const nextDeps = { ...deps, ctx: contextFrom(next) };
        routing = { ctx: nextDeps.ctx, deps: nextDeps, handleResponses: createResponsesHandler(nextDeps) };
    };
    let fontAllowList;
    // The real port once listening (tests listen on port 0).
    const liveConfig = () => {
        const address = server.address();
        return address && typeof address === "object" ? { ...options.config, port: address.port } : options.config;
    };
    // The one place the gateway token is read, so a later rotation swaps it for every check (D13).
    const gatewayToken = options.gatewayToken ?? (() => options.config.token);
    // D13: with the app plane mounted the page never carries the token unless the owner opted in. Read
    // from the routing context, so the opt-in saved in Sistema applies on the next page load (S8).
    const tokenInPage = () => options.app === undefined || routing.ctx.config.dashboardTokenInPage;
    const web = createWebStatic({
        instanceId: options.app?.instanceId ?? randomToken(16),
        ...(options.dashboardHtml !== undefined ? { shellTemplate: options.dashboardHtml } : {}),
        appOrigin: () => (options.app !== undefined ? appOrigin(liveConfig()) : undefined),
        pageToken: () => (tokenInPage() ? gatewayToken() : undefined),
        log,
    });
    async function font(name, res) {
        fontAllowList ??= readFontAllowList(dashboardFontsDir());
        const allowed = await fontAllowList;
        if (!isPlainFileName(name) || !allowed.has(name)) {
            sendJson(res, 404, openAiError("Font not found.", "invalid_request_error", "not_found"));
            return;
        }
        const data = await readFile(join(dashboardFontsDir(), name));
        res.writeHead(200, {
            "content-type": "font/woff2",
            "content-length": data.byteLength,
            "cache-control": `public, max-age=${FONT_CACHE_SECONDS}`,
        });
        res.end(data);
    }
    async function handle(req, res) {
        baseSecurityHeaders(res);
        // §3.2 step 0 (SC-23): before the Host check and every route.
        if (isWorkerScriptRequest(req))
            return serveNoopWorker(res);
        const config = liveConfig();
        const host = checkHost(req, config);
        if (!host.ok) {
            sendJson(res, host.status, openAiError(host.message, "forbidden", "forbidden"));
            return;
        }
        const rawPath = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
        // The client's files are public and served on every allowed Host, so the shell loads there too (D29).
        if (rawPath.startsWith(STATIC_PREFIX))
            return web.serveStatic(req, res, rawPath);
        // §3.2 step 3: the app plane runs before the gateway's Origin, CORS and token code (SC-5, SC-6).
        if (isAppPath(rawPath)) {
            if (options.app)
                return options.app.handle(req, res, appOrigin(config));
            sendJson(res, 404, openAiError(`No route for ${req.method ?? "GET"} ${rawPath}.`, "invalid_request_error", "not_found"));
            return;
        }
        const verdict = checkOrigin(req, config);
        if (!verdict.ok) {
            sendJson(res, verdict.status, openAiError(verdict.message, "forbidden", "forbidden"));
            return;
        }
        const path = rawPath.replace(/\/+$/, "") || "/";
        const method = req.method ?? "GET";
        // SC-6: CORS for allowedOrigins only on the OpenAI-compatible routes, never on /, fonts, /health or /api.
        const origin = req.headers.origin;
        const cors = isV1Path(path) && origin && isExtraOrigin(origin, config) ? corsHeaders(origin) : {};
        for (const [name, value] of Object.entries(cors))
            res.setHeader(name, value);
        if (method === "OPTIONS") {
            res.writeHead(Object.keys(cors).length > 0 ? 204 : 403);
            res.end();
            return;
        }
        if (method === "GET" && (path === "/" || path === "/index.html"))
            return web.serveShell(req, res);
        if (method === "GET" && path.startsWith(FONT_ROUTE_PREFIX))
            return font(path.slice(FONT_ROUTE_PREFIX.length), res);
        if (method === "GET" && path === "/health") {
            sendJson(res, 200, { ok: true, name: "freevibe", version: options.version });
            return;
        }
        const { ctx, deps, handleResponses } = routing;
        const needsToken = path.startsWith("/v1") || path.startsWith("/api");
        if (needsToken && !tokenMatches(presentedToken(req), gatewayToken())) {
            sendJson(res, 401, openAiError('Missing or wrong freevibe token. Use the "API key" printed by "freevibe token".', "authentication_error", "invalid_api_key"));
            return;
        }
        if (method === "GET" && path === "/v1/models") {
            const data = listModelIds(ctx).map((id) => ({ id, object: "model", created: 0, owned_by: "freevibe" }));
            sendJson(res, 200, { object: "list", data });
            return;
        }
        if (method === "GET" && path === "/api/status") {
            sendJson(res, 200, buildStatus(ctx, cooldowns, usage, { version: options.version, baseUrl: gatewayBaseUrl(config), now: clock() }));
            return;
        }
        if (method === "POST" && path === "/v1/chat/completions") {
            const body = parseChatBody(await readBody(req, MAX_BODY_BYTES));
            await routeChat(body, res, clientSignalFor(res), deps);
            return;
        }
        if (method === "POST" && path === "/v1/responses") {
            const body = parseJsonObject(await readBody(req, MAX_BODY_BYTES));
            await handleResponses(body, res, clientSignalFor(res));
            return;
        }
        if (path === "/v1/completions" || path === "/v1/embeddings") {
            sendJson(res, 501, openAiError(`freevibe supports /v1/chat/completions and /v1/responses only. Set your tool to the "OpenAI compatible" chat API.`, "invalid_request_error", "not_supported"));
            return;
        }
        sendJson(res, 404, openAiError(`No route for ${method} ${path}.`, "invalid_request_error", "not_found"));
    }
    const listener = (req, res) => {
        handle(req, res).catch((error) => {
            if (error instanceof HttpError) {
                sendJson(res, error.status, openAiError(error.message, "invalid_request_error", "bad_request"));
                return;
            }
            log(`internal error: ${error instanceof Error ? error.message : String(error)}`);
            sendJson(res, 500, openAiError("freevibe hit an internal error. Check the gateway log.", "api_error", "internal_error"));
        });
    };
    const server = limitedServer(listener);
    return { server, deps, usage, cooldowns, listener, reload };
}
/** An HTTP server for `listener` with the gateway's limits (F10). */
function limitedServer(listener) {
    const server = createServer(listener);
    applyServerLimits(server);
    return server;
}
/**
 * Listens on the config's loopback address (`localhost` is read as 127.0.0.1, D29) and, with
 * `bothLoopbacks` (serve, start), on the other loopback family with the same port (F6).
 * A taken address rejects with LoopbackTakenError (code EADDRINUSE, `address`, `port`).
 */
export async function startGateway(options) {
    const { server, usage, cooldowns, listener, reload } = createGatewayServer(options);
    await usage.load();
    const servers = await bindLoopbacks(server, () => limitedServer(listener), bindHost(options.config), options.config.port, options.bothLoopbacks === true);
    const address = server.address();
    const config = { ...options.config, port: address.port };
    return {
        server,
        url: appOrigin(config),
        baseUrl: gatewayBaseUrl(config),
        port: address.port,
        cooldowns,
        usage,
        reload,
        close: async () => {
            await usage.flush();
            await Promise.all(servers.map(closeServer));
        },
    };
}
