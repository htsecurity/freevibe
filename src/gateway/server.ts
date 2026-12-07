import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { randomBytes } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AddressInfo } from "node:net";
import type { Catalog } from "../catalog/schema.js";
import type { ResolvedKey } from "../lib/keys.js";
import { gatewayBaseUrl, type UserConfig } from "../lib/config.js";
import { Cooldowns } from "./cooldown.js";
import { routeChat, sendJson, openAiError, type RouterDeps } from "./router.js";
import { createResponsesHandler } from "./responses.js";
import { checkHostAndOrigin, isExtraOrigin, presentedToken, tokenMatches } from "./security.js";
import { buildStatus, listModelIds } from "./status.js";
import { UsageStore } from "./usage.js";
import type { FetchLike } from "./upstream.js";
import type { TargetContext } from "./targets.js";
import type { AnthropicCapabilities } from "./anthropic-models.js";
import type { ReasoningEfforts } from "./effort.js";

export const MAX_BODY_BYTES = 32 * 1024 * 1024;

export interface GatewayOptions {
  catalog: Catalog;
  config: UserConfig;
  keys: Readonly<Record<string, ResolvedKey>>;
  aliasesOnly?: boolean;
  /** In-memory routes of the running app (TargetContext.sessionRoutes). */
  sessionRoutes?: TargetContext["sessionRoutes"];
  /** The efforts each model accepts (market data), for the effort sent upstream. */
  reasoningEfforts?: ReasoningEfforts;
  /** Live Models API capabilities of direct Anthropic models, for the request shape (R4-3). */
  anthropicCapabilities?: AnthropicCapabilities;
  version: string;
  fetchImpl?: FetchLike;
  clock?: () => number;
  usagePath?: string;
  log?: (line: string) => void;
  headersTimeoutMs?: number;
  /** Longest wait for a stream's first token before trying the next provider (tests shorten it). */
  firstDataTimeoutMs?: number;
  /** Override the dashboard HTML (tests). */
  dashboardHtml?: string;
}

export interface RunningGateway {
  server: Server;
  url: string;
  baseUrl: string;
  port: number;
  cooldowns: Cooldowns;
  usage: UsageStore;
  close: () => Promise<void>;
}

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function dashboardPath(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  return join(here, "..", "..", "assets", "dashboard", "index.html");
}

export function dashboardFontsDir(): string {
  return join(dirname(dashboardPath()), "fonts");
}

const FONT_ROUTE_PREFIX = "/assets/fonts/";
const FONT_CACHE_SECONDS = 86_400;

/** File names the font route may serve: exactly the .woff2 files shipped in assets/dashboard/fonts. */
async function readFontAllowList(dir: string): Promise<ReadonlySet<string>> {
  try {
    const names = await readdir(dir);
    return new Set(names.filter((name) => name.endsWith(".woff2")));
  } catch {
    return new Set();
  }
}

function isPlainFileName(name: string): boolean {
  return name.length > 0 && !name.includes("/") && !name.includes("\\") && !name.includes("..");
}

async function readBody(req: IncomingMessage, limit: number): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
    size += buffer.byteLength;
    if (size > limit) throw new HttpError(413, `Request body is larger than ${Math.round(limit / 1024 / 1024)} MB.`);
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function parseJsonObject(text: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new HttpError(400, "Request body must be JSON.");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new HttpError(400, "Request body must be a JSON object.");
  }
  return parsed as Record<string, unknown>;
}

function parseChatBody(text: string): Record<string, unknown> {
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
function clientSignalFor(res: ServerResponse): AbortSignal {
  const controller = new AbortController();
  res.on("close", () => {
    if (!res.writableFinished) controller.abort();
  });
  return controller.signal;
}

function baseSecurityHeaders(res: ServerResponse): void {
  res.setHeader("x-content-type-options", "nosniff");
  res.setHeader("referrer-policy", "no-referrer");
  res.setHeader("x-frame-options", "DENY");
}

function corsHeaders(origin: string): Record<string, string> {
  return {
    "access-control-allow-origin": origin,
    "access-control-allow-headers": "authorization, content-type, x-api-key",
    "access-control-allow-methods": "GET, POST, OPTIONS",
    "access-control-max-age": "600",
    vary: "Origin",
  };
}

function escapeAttribute(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function renderDashboard(template: string, token: string, nonce: string): string {
  return template.split("{{FREEVIBE_TOKEN}}").join(escapeAttribute(token)).split("{{NONCE}}").join(nonce);
}

function dashboardCsp(nonce: string): string {
  return [
    "default-src 'none'",
    `script-src 'nonce-${nonce}'`,
    `style-src 'nonce-${nonce}'`,
    "connect-src 'self'",
    "img-src 'self' data:",
    "font-src 'self' data:",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join("; ");
}

export function createGatewayServer(options: GatewayOptions): { server: Server; deps: RouterDeps; usage: UsageStore; cooldowns: Cooldowns } {
  const clock = options.clock ?? Date.now;
  const cooldowns = new Cooldowns(clock);
  const usage = new UsageStore(options.usagePath, clock);
  const log = options.log ?? ((line: string) => console.log(`[${new Date(clock()).toLocaleTimeString()}] ${line}`));
  const ctx: TargetContext = {
    catalog: options.catalog, config: options.config, keys: options.keys, aliasesOnly: options.aliasesOnly ?? false,
    ...(options.sessionRoutes ? { sessionRoutes: options.sessionRoutes } : {}),
  };
  const deps: RouterDeps = {
    ctx,
    cooldowns,
    usage,
    fetchImpl: options.fetchImpl ?? ((input, init) => fetch(input, init)),
    clock,
    log,
    ...(options.headersTimeoutMs ? { headersTimeoutMs: options.headersTimeoutMs } : {}),
    ...(options.firstDataTimeoutMs ? { firstDataTimeoutMs: options.firstDataTimeoutMs } : {}),
    ...(options.reasoningEfforts ? { reasoningEfforts: options.reasoningEfforts } : {}),
    ...(options.anthropicCapabilities ? { anthropicCapabilities: options.anthropicCapabilities } : {}),
  };
  const handleResponses = createResponsesHandler(deps);
  let dashboardTemplate: string | undefined = options.dashboardHtml;
  let fontAllowList: Promise<ReadonlySet<string>> | undefined;
  // The real port once listening (tests listen on port 0).
  const liveConfig = (): UserConfig => {
    const address = server.address();
    return address && typeof address === "object" ? { ...options.config, port: address.port } : options.config;
  };

  async function dashboard(res: ServerResponse): Promise<void> {
    dashboardTemplate ??= await readFile(dashboardPath(), "utf8");
    const nonce = randomBytes(16).toString("base64");
    const html = renderDashboard(dashboardTemplate, options.config.token, nonce);
    res.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "content-security-policy": dashboardCsp(nonce),
    });
    res.end(html);
  }

  async function font(name: string, res: ServerResponse): Promise<void> {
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

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    baseSecurityHeaders(res);
    const config = liveConfig();
    const verdict = checkHostAndOrigin(req, config);
    if (!verdict.ok) {
      sendJson(res, verdict.status, openAiError(verdict.message, "forbidden", "forbidden"));
      return;
    }
    const origin = req.headers.origin;
    const cors = isExtraOrigin(origin, config) && origin ? corsHeaders(origin) : {};
    for (const [name, value] of Object.entries(cors)) res.setHeader(name, value);

    const path = new URL(req.url ?? "/", "http://127.0.0.1").pathname.replace(/\/+$/, "") || "/";
    const method = req.method ?? "GET";

    if (method === "OPTIONS") {
      res.writeHead(Object.keys(cors).length > 0 ? 204 : 403);
      res.end();
      return;
    }
    if (method === "GET" && (path === "/" || path === "/index.html")) return dashboard(res);
    if (method === "GET" && path.startsWith(FONT_ROUTE_PREFIX)) return font(path.slice(FONT_ROUTE_PREFIX.length), res);
    if (method === "GET" && path === "/health") {
      sendJson(res, 200, { ok: true, name: "freevibe", version: options.version });
      return;
    }

    const needsToken = path.startsWith("/v1") || path.startsWith("/api");
    if (needsToken && !tokenMatches(presentedToken(req), options.config.token)) {
      sendJson(
        res,
        401,
        openAiError('Missing or wrong freevibe token. Use the "API key" printed by "freevibe token".', "authentication_error", "invalid_api_key"),
      );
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
      sendJson(
        res,
        501,
        openAiError(
          `freevibe supports /v1/chat/completions and /v1/responses only. Set your tool to the "OpenAI compatible" chat API.`,
          "invalid_request_error",
          "not_supported",
        ),
      );
      return;
    }
    sendJson(res, 404, openAiError(`No route for ${method} ${path}.`, "invalid_request_error", "not_found"));
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((error: unknown) => {
      if (error instanceof HttpError) {
        sendJson(res, error.status, openAiError(error.message, "invalid_request_error", "bad_request"));
        return;
      }
      log(`internal error: ${error instanceof Error ? error.message : String(error)}`);
      sendJson(res, 500, openAiError("freevibe hit an internal error. Check the gateway log.", "api_error", "internal_error"));
    });
  });
  server.requestTimeout = 0;
  server.headersTimeout = 30_000;
  server.keepAliveTimeout = 30_000;
  return { server, deps, usage, cooldowns };
}

export async function startGateway(options: GatewayOptions): Promise<RunningGateway> {
  const { server, usage, cooldowns } = createGatewayServer(options);
  await usage.load();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.config.port, options.config.host === "localhost" ? "127.0.0.1" : options.config.host, () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address = server.address() as AddressInfo;
  const config = { ...options.config, port: address.port };
  return {
    server,
    url: `http://${config.host === "::1" ? "[::1]" : config.host}:${address.port}`,
    baseUrl: gatewayBaseUrl(config),
    port: address.port,
    cooldowns,
    usage,
    close: async () => {
      await usage.flush();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    },
  };
}
