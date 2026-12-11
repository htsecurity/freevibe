/**
 * A read-only static server for what the contestants built, on its own loopback port, so model-written
 * HTML never runs on the web app's origin. URLs are `/<token>/<runId>/<lane>/<path>`: the token is an
 * HMAC of the run id under 32 random bytes per server, so a URL is a capability no other page can guess,
 * and a page of one run cannot address another run's files; the lane folder comes from
 * the saved run record, never from the URL. Only GET and HEAD, only 127.0.0.1/localhost Host headers
 * (no DNS rebinding), no dot segments or hidden files, and the real path of every file must stay inside
 * the lane's real folder (a symlink in a copy cannot reach out). Responses carry a CSP sandbox, so a
 * page always runs as an opaque origin; `Access-Control-Allow-Origin: *` lets such a page load its own
 * module scripts and fetch its own files (behind the unguessable token). localStorage still throws there.
 * `connect-src` limits fetch, XHR, WebSocket and beacons to this server, and `form-action 'none'` stops
 * form posts, so a page cannot simply send what it reads elsewhere. Scripts, styles, images and fonts
 * may still load from anywhere (pages built with a CDN must work), so this narrows, not closes, the
 * ways out: a preview is code a model wrote.
 */
import { createHmac, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { deniedByName } from "../agent/fs/deny.js";
import { isInsideRoot } from "../agent/fs/confine.js";
import { isRunId, LANE_FOLDER_PATTERN } from "./paths.js";
import { loadRun } from "./store.js";

const MAX_FILE_BYTES = 25 * 1024 * 1024;

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".wasm": "application/wasm",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".mp4": "video/mp4",
};

const BASE_HEADERS = {
  "x-content-type-options": "nosniff",
  "cache-control": "no-store",
  "referrer-policy": "no-referrer",
  // A sandboxed page's origin is "null": its module scripts and fetch() of its own files are CORS requests.
  "access-control-allow-origin": "*",
};

export interface PreviewServer {
  readonly port: number;
  /** `http://127.0.0.1:<port>/<token>/<runId>/<lane>/<entry>`: the only way to address this server. */
  url(runId: string, lane: number, entry?: string): string;
  close(): Promise<void>;
}

export interface PreviewOptions {
  /** Serve only this run (else every saved run). */
  readonly runId?: string;
  /** Default 0: a free port. */
  readonly port?: number;
}

/**
 * Even opened directly (not in the app's sandboxed iframe), the page runs as an opaque origin; it may
 * connect only to this server (named by origin: `'self'` does not match from an opaque origin).
 */
const contentPolicy = (port: number): string =>
  `sandbox allow-scripts; connect-src http://127.0.0.1:${port} http://localhost:${port}; form-action 'none'; base-uri 'none'`;

/** The URL token of one run: different for every run, unguessable without the server's secret. */
const runToken = (secret: Buffer, runId: string): string => createHmac("sha256", secret).update(runId).digest("base64url").slice(0, 32);

function reply(res: ServerResponse, status: number, text: string, extra: Record<string, string> = {}): void {
  res.writeHead(status, { ...BASE_HEADERS, "content-type": "text/plain; charset=utf-8", ...extra });
  res.end(text);
}

/** The URL path's segments, decoded; undefined for anything suspicious. */
export function previewSegments(rawUrl: string): readonly string[] | undefined {
  const pathname = rawUrl.split(/[?#]/u, 1)[0] ?? "";
  if (!pathname.startsWith("/")) return undefined;
  const raw = pathname.slice(1).split("/");
  const segments: string[] = [];
  for (const [index, part] of raw.entries()) {
    if (part === "" && index === raw.length - 1) break;
    let decoded: string;
    try {
      decoded = decodeURIComponent(part);
    } catch {
      return undefined;
    }
    if (decoded === "" || decoded.startsWith(".") || decoded.includes("\0") || /[/\\:]/u.test(decoded)) return undefined;
    segments.push(decoded);
  }
  return segments;
}

/** The real folder of a saved lane copy, checked against the run record's own layout. */
async function laneRoot(runId: string, lane: number): Promise<string | undefined> {
  const record = await loadRun(runId);
  const state = record?.lanes.find((item) => item.lane === lane);
  if (record === undefined || state === undefined) return undefined;
  const folder = path.basename(state.copyPath);
  if (path.dirname(state.copyPath) !== record.copiesDir || path.basename(record.copiesDir) !== runId || !LANE_FOLDER_PATTERN.test(folder)) return undefined;
  return realpath(state.copyPath).catch(() => undefined);
}

/** A regular file inside `root` by real path, or undefined. A folder means its index.html. */
async function servedFile(root: string, segments: readonly string[]): Promise<{ readonly file: string; readonly folder: boolean } | undefined> {
  const real = await realpath(path.join(root, ...segments)).catch(() => undefined);
  if (real === undefined || !isInsideRoot(root, real)) return undefined;
  const info = await stat(real);
  if (info.isDirectory()) {
    const index = await realpath(path.join(real, "index.html")).catch(() => undefined);
    if (index === undefined || !isInsideRoot(root, index) || !(await stat(index)).isFile()) return undefined;
    return { file: index, folder: true };
  }
  return info.isFile() && info.size <= MAX_FILE_BYTES ? { file: real, folder: false } : undefined;
}

interface Served {
  readonly port: number;
  readonly secret: Buffer;
  readonly only: string | undefined;
}

async function handle(req: IncomingMessage, res: ServerResponse, served: Served): Promise<void> {
  res.setHeader("content-security-policy", contentPolicy(served.port));
  if (req.method !== "GET" && req.method !== "HEAD") return reply(res, 405, "Method not allowed.", { allow: "GET, HEAD" });
  if (req.headers.host !== `127.0.0.1:${served.port}` && req.headers.host !== `localhost:${served.port}`) return reply(res, 421, "Wrong host.");
  const rawUrl = req.url ?? "/";
  const segments = previewSegments(rawUrl);
  const [token, runId, laneText, ...rest] = segments ?? [];
  if (token === undefined || runId === undefined || laneText === undefined || !isRunId(runId) || token !== runToken(served.secret, runId) || (served.only !== undefined && runId !== served.only) || !/^[1-9][0-9]?$/u.test(laneText)) {
    return reply(res, 404, "Not found.");
  }
  const root = await laneRoot(runId, Number(laneText));
  const target = root === undefined ? undefined : await servedFile(root, rest);
  if (root === undefined || target === undefined || deniedByName(path.relative(root, target.file).split(path.sep).join("/")) !== undefined) {
    return reply(res, 404, "Not found.");
  }
  const pathname = rawUrl.split(/[?#]/u, 1)[0] ?? "";
  if (target.folder && !pathname.endsWith("/")) return reply(res, 308, "Moved.", { location: `${pathname}/` });
  const body = await readFile(target.file);
  res.writeHead(200, { ...BASE_HEADERS, "content-type": CONTENT_TYPES[path.extname(target.file).toLowerCase()] ?? "application/octet-stream", "content-length": String(body.length) });
  res.end(req.method === "HEAD" ? undefined : body);
}

export async function startPreviewServer(options: PreviewOptions = {}): Promise<PreviewServer> {
  if (options.runId !== undefined && !isRunId(options.runId)) throw new Error("Invalid arena run id.");
  let port = 0;
  const secret = randomBytes(32);
  const server: Server = createServer((req, res) => {
    handle(req, res, { port, secret, only: options.runId }).catch(() => {
      if (!res.headersSent) reply(res, 500, "Error.");
      else res.destroy();
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? 0, "127.0.0.1", () => resolve());
  });
  port = (server.address() as AddressInfo).port;
  return {
    port,
    url: (runId, lane, entry = "") => `http://127.0.0.1:${port}/${runToken(secret, runId)}/${encodeURIComponent(runId)}/${lane}/${entry.split("/").map(encodeURIComponent).join("/")}`,
    close: () => new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    }),
  };
}
