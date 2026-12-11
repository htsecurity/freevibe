/**
 * The web client's shell and static files (web spec §3.2 steps 0, 3.2 and 4; SC-7, SC-8, SC-23; D13, D29).
 *
 * - Step 0: any request with `Service-Worker: script` gets a no-op worker that unregisters itself, with
 *   `Clear-Site-Data: "cache"`, before anything else runs (a worker planted while freevibe was down is
 *   replaced at its next update check).
 * - `GET /` serves `dist/client/index.html`, `no-store`, with the SC-7 CSP. It names the canonical
 *   origin (`fv-app-origin`) when the app plane is mounted, and carries the gateway token
 *   (`fv-gateway-token`) only when the owner opted in or no plane is mounted (D13). The per-launch URL
 *   (`/?l=…`) also sends `Clear-Site-Data: "cache"`, purging a poisoned `/` entry.
 * - `/app/static/<instanceId>/<name>` serves only names listed in `dist/client/manifest.json`, by exact
 *   lookup, and only when the bytes match the manifest's SRI. The per-process path segment replaces the
 *   spec's `?v=<instanceId>`: relative module imports inherit it, so a nested module can never be
 *   answered from a cache entry planted while freevibe was down (a query would be dropped by them).
 */
import { createHash } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

/** SC-7, verbatim. */
export const SHELL_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "connect-src 'self'",
  "img-src 'self' data:",
  "font-src 'self'",
  "worker-src 'none'",
  "manifest-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
  "require-trusted-types-for 'script'",
  "trusted-types 'none'",
].join("; ");

/** The only origin a shell may frame: the arena's preview server on the IPv4 loopback. */
const FRAME_ORIGIN = /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/u;

/**
 * SC-7 plus `frame-src <origin>` when the arena's preview server runs (design "Web": model-written pages
 * load only from that loopback origin, inside `sandbox="allow-scripts"` iframes). Without one, or with
 * anything that is not exactly `http://127.0.0.1:<port>`, it is SHELL_CSP byte for byte.
 */
export function shellCsp(frameOrigin?: string): string {
  return frameOrigin !== undefined && FRAME_ORIGIN.test(frameOrigin) ? `${SHELL_CSP}; frame-src ${frameOrigin}` : SHELL_CSP;
}

/**
 * The arena's frame origin by app-plane instance: the plane registers it (src/web/plane.ts) and the shell
 * of the same instance reads it, so the gateway server needs no new option.
 */
let frameSources: ReadonlyMap<string, () => string | undefined> = new Map();

/** Registers the frame origin of an app-plane instance; the returned function removes it. */
export function registerFrameSource(instanceId: string, source: () => string | undefined): () => void {
  frameSources = new Map([...frameSources, [instanceId, source]]);
  return () => {
    if (frameSources.get(instanceId) === source) frameSources = new Map([...frameSources].filter(([id]) => id !== instanceId));
  };
}

function frameOriginOf(instanceId: string): string | undefined {
  const origin = frameSources.get(instanceId)?.();
  return origin !== undefined && FRAME_ORIGIN.test(origin) ? origin : undefined;
}

export const STATIC_PREFIX = "/app/static/";
const LAUNCH_QUERY = "l";
const META_SLOT = "<!--fv:meta-->";
const INSTANCE_SLOT = "{{V}}";

/** The worker every `Service-Worker: script` request gets: it takes over, unregisters and reloads its pages. */
export const NOOP_WORKER = [
  "// freevibe never uses a Service Worker (SC-23). This one replaces any worker found here and removes it.",
  "// It has no fetch handler, so the reloads it starts go to the network. It claims its clients first",
  "// (WebKit only lets a worker navigate the clients it controls), drops the fragment (a fragment-only",
  "// change would not reload), and does not wait for the reloads: their fetches wait for activation.",
  "self.addEventListener(\"install\", () => { self.skipWaiting(); });",
  "self.addEventListener(\"activate\", (event) => {",
  "  event.waitUntil(self.clients.claim()",
  "    .then(() => self.clients.matchAll({ type: \"window\" }))",
  "    .then((clients) => { for (const client of clients) client.navigate(client.url.split(\"#\")[0]).catch(() => undefined); })",
  "    .finally(() => self.registration.unregister()));",
  "});",
  "",
].join("\n");

const fileNameSchema = z.string().regex(/^[a-z0-9-]+(?:\/[a-z0-9-]+)*\.(?:js|css)$/u);
const manifestSchema = z.object({
  version: z.literal(1),
  files: z.record(fileNameSchema, z.object({ integrity: z.string().regex(/^sha384-[A-Za-z0-9+/]+=*$/u) }).strict()),
}).strict();
export type ClientManifest = z.infer<typeof manifestSchema>;

/** `dist/client`, from both `src/web` (tests) and `dist/web` (the published CLI). */
export function clientDir(): string {
  return join(dirname(fileURLToPath(import.meta.url)), "..", "..", "dist", "client");
}

export async function readClientManifest(dir: string): Promise<ClientManifest> {
  return manifestSchema.parse(JSON.parse(await readFile(join(dir, "manifest.json"), "utf8")));
}

export function sri(bytes: Buffer): string {
  return `sha384-${createHash("sha384").update(bytes).digest("base64")}`;
}

export interface WebStaticOptions {
  /** Random per process (the app plane's, when mounted). */
  readonly instanceId: string;
  /** Overrides `dist/client` (tests). */
  readonly dir?: string;
  /** Overrides the shell template (tests, embedded gateways). */
  readonly shellTemplate?: string;
  /** The canonical origin when the app plane is mounted, else undefined. */
  readonly appOrigin: () => string | undefined;
  /** The gateway token when it may be in the page (D13), else undefined. */
  readonly pageToken: () => string | undefined;
  readonly log?: (line: string) => void;
}

export interface WebStatic {
  readonly instanceId: string;
  serveShell(req: IncomingMessage, res: ServerResponse): Promise<void>;
  serveStatic(req: IncomingMessage, res: ServerResponse, path: string): Promise<void>;
}

export function isWorkerScriptRequest(req: IncomingMessage): boolean {
  const value = req.headers["service-worker"];
  return (Array.isArray(value) ? value[0] : value)?.toLowerCase() === "script";
}

/** SC-23 step 1. */
export function serveNoopWorker(res: ServerResponse): void {
  res.writeHead(200, {
    "content-type": "text/javascript; charset=utf-8",
    "cache-control": "no-store",
    "clear-site-data": "\"cache\"",
  });
  res.end(NOOP_WORKER);
}

function escapeAttribute(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function metaTag(name: string, content: string): string {
  return `<meta name="${name}" content="${escapeAttribute(content)}">`;
}

function contentType(name: string): string {
  return name.endsWith(".css") ? "text/css; charset=utf-8" : "text/javascript; charset=utf-8";
}

function notFound(res: ServerResponse): void {
  res.writeHead(404, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
  res.end("Not found.");
}

/** `<instanceId>/<name>` from `/app/static/<instanceId>/<name>`, undecoded; undefined when malformed. */
function splitStaticPath(path: string): { instance: string; name: string } | undefined {
  const rest = path.slice(STATIC_PREFIX.length);
  const slash = rest.indexOf("/");
  if (slash <= 0) return undefined;
  return { instance: rest.slice(0, slash), name: rest.slice(slash + 1) };
}

export function createWebStatic(options: WebStaticOptions): WebStatic {
  const dir = options.dir ?? clientDir();
  let manifest: Promise<ClientManifest> | undefined;
  let template: Promise<string> | undefined;
  const files = new Map<string, Promise<Buffer | undefined>>();

  const loadManifest = (): Promise<ClientManifest> => {
    manifest ??= readClientManifest(dir);
    return manifest;
  };

  /** The file's bytes, only when they match the manifest's SRI (a changed file is never served). */
  const loadFile = (name: string, integrity: string): Promise<Buffer | undefined> => {
    const cached = files.get(name);
    if (cached !== undefined) return cached;
    const loaded = readFile(join(dir, name)).then((bytes) => {
      if (sri(bytes) === integrity) return bytes;
      options.log?.(`web client: ${name} does not match its manifest entry; not served`);
      return undefined;
    }, () => undefined);
    files.set(name, loaded);
    return loaded;
  };

  const renderShell = (raw: string, frame: string | undefined): string => {
    const origin = options.appOrigin();
    const token = options.pageToken();
    const metas = [
      ...(origin !== undefined ? [metaTag("fv-app-origin", origin)] : []),
      ...(token !== undefined ? [metaTag("fv-gateway-token", token)] : []),
      // The arena page compares it with the preview origin it is given: the CSP of this page allows exactly it.
      ...(frame !== undefined ? [metaTag("fv-frame-origin", frame)] : []),
    ].join("\n");
    return raw.split(INSTANCE_SLOT).join(options.instanceId).split(META_SLOT).join(metas);
  };

  return {
    instanceId: options.instanceId,
    async serveShell(req, res) {
      template ??= options.shellTemplate !== undefined ? Promise.resolve(options.shellTemplate) : readFile(join(dir, "index.html"), "utf8");
      const frame = frameOriginOf(options.instanceId);
      const html = renderShell(await template, frame);
      const launch = new URL(req.url ?? "/", "http://127.0.0.1").searchParams.has(LAUNCH_QUERY);
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "content-security-policy": shellCsp(frame),
        ...(launch ? { "clear-site-data": "\"cache\"" } : {}),
      });
      res.end(html);
    },
    async serveStatic(req, res, path) {
      const method = req.method ?? "GET";
      if (method === "OPTIONS") {
        res.writeHead(403, { "cache-control": "no-store" });
        res.end();
        return;
      }
      const parts = splitStaticPath(path);
      if ((method !== "GET" && method !== "HEAD") || parts === undefined || parts.instance !== options.instanceId) return notFound(res);
      const entry = Object.hasOwn((await loadManifest()).files, parts.name) ? (await loadManifest()).files[parts.name] : undefined;
      const bytes = entry === undefined ? undefined : await loadFile(parts.name, entry.integrity);
      if (bytes === undefined) return notFound(res);
      res.writeHead(200, {
        "content-type": contentType(parts.name),
        "content-length": bytes.byteLength,
        "cache-control": "no-store",
        "content-security-policy": SHELL_CSP,
      });
      res.end(method === "HEAD" ? undefined : bytes);
    },
  };
}
