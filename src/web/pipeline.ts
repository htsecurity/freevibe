/**
 * The app plane's request checks (web spec §3.2 step 3), as small pure functions over the request, in
 * the order plane.ts runs them: canonical Host (421), Fetch Metadata (403), Origin (403, with the CLI
 * mint exception), JSON-only capped bodies (415, 413, 408, 400), and the credential headers. Responses
 * use the §2.1 envelope with `Cache-Control: no-store`.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import type { z } from "zod";
import type { ApiErrorCode, ApiEnvelope, HeldBy, WireLocalized } from "./protocol.js";
import { parseInput } from "./schemas.js";

/** §2.1 body caps: 256 KB in general, 16 KB on key and auth routes. */
export const WEB_MAX_BODY_BYTES = 256 * 1024;
export const WEB_SMALL_BODY_BYTES = 16 * 1024;
/** SC-22: reading one request body may take at most this long. */
export const BODY_TIMEOUT_MS = 10_000;

export const APP_COOKIE = "fv_app";
export const APP_HEADER = "x-fv-app";
export const MINT_HEADER = "x-fv-mint";

export class PlaneError extends Error {
  readonly status: number;
  readonly code: ApiErrorCode;
  readonly text: WireLocalized;
  readonly fields?: readonly string[];
  readonly heldBy?: HeldBy;
  readonly detail?: Readonly<Record<string, string | number | boolean>>;
  constructor(status: number, code: ApiErrorCode, text: WireLocalized, fields?: readonly string[], heldBy?: HeldBy, detail?: Readonly<Record<string, string | number | boolean>>) {
    super(text.en);
    this.status = status;
    this.code = code;
    this.text = text;
    if (fields !== undefined) this.fields = fields;
    if (heldBy !== undefined) this.heldBy = heldBy;
    if (detail !== undefined) this.detail = detail;
  }
}

const COPY = {
  wrongHost: { es: "El panel solo responde en su dirección propia.", en: "The panel only answers on its own address." },
  forbidden: { es: "Petición no permitida.", en: "Request not allowed." },
  media: { es: "Solo se acepta JSON.", en: "Only JSON is accepted." },
  tooLarge: { es: "La petición es demasiado grande.", en: "The request is too large." },
  timeout: { es: "La petición tardó demasiado.", en: "The request took too long." },
  invalid: { es: "La petición no es válida.", en: "The request is not valid." },
} as const satisfies Record<string, WireLocalized>;

const header = (req: IncomingMessage, name: string): string | undefined => {
  const value = req.headers[name];
  return Array.isArray(value) ? value[0] : value;
};

/** `host:port` of the canonical origin (`http://127.0.0.1:4141` → `127.0.0.1:4141`). */
export function canonicalHost(appOrigin: string): string {
  return new URL(appOrigin).host;
}

/** §3.2 step 3.3 (D29): the app plane answers only the canonical IP literal. */
export function checkCanonicalHost(req: IncomingMessage, appOrigin: string): void {
  if (header(req, "host")?.toLowerCase() !== canonicalHost(appOrigin)) throw new PlaneError(421, "wrong-host", COPY.wrongHost);
}

/** §3.2 step 3.4: Sec-Fetch-Site, when present, must be same-origin; a top-level navigation is refused. */
export function checkFetchMetadata(req: IncomingMessage): void {
  const site = header(req, "sec-fetch-site");
  if (site !== undefined && site !== "same-origin") throw new PlaneError(403, "forbidden", COPY.forbidden);
  if (header(req, "sec-fetch-mode") === "navigate") throw new PlaneError(403, "forbidden", COPY.forbidden);
}

/** §3.2 step 3.5: other methods than GET/HEAD need the canonical Origin; on GET a present one must match. */
export function checkOrigin(req: IncomingMessage, appOrigin: string): void {
  const origin = header(req, "origin");
  const method = req.method ?? "GET";
  const readOnly = method === "GET" || method === "HEAD";
  if (origin === undefined ? !readOnly : origin.toLowerCase().replace(/\/+$/u, "") !== appOrigin) {
    throw new PlaneError(403, "forbidden", COPY.forbidden);
  }
}

/** SC-2: the CLI's mint carries no Origin, Cookie or Sec-Fetch-* header, so no browser page can send it. */
export function checkMintHeaders(req: IncomingMessage): void {
  const names = Object.keys(req.headers);
  if (names.some((name) => name === "origin" || name === "cookie" || name.startsWith("sec-fetch-"))) {
    throw new PlaneError(403, "forbidden", COPY.forbidden);
  }
}

function isJsonType(value: string | undefined): boolean {
  return value !== undefined && value.split(";")[0]?.trim().toLowerCase() === "application/json";
}

/**
 * Reads a JSON body: `application/json` only (415), at most `limit` bytes (413), within BODY_TIMEOUT_MS
 * (408). No body at all reads as `{}`. Parse errors never echo the text.
 */
export async function readJsonBody(req: IncomingMessage, limit: number, timeoutMs = BODY_TIMEOUT_MS): Promise<unknown> {
  const declared = Number.parseInt(header(req, "content-length") ?? "", 10);
  if (Number.isFinite(declared) && declared > limit) throw new PlaneError(413, "too-large", COPY.tooLarge);
  const text = await collect(req, limit, timeoutMs);
  if (text.length === 0) return {};
  if (!isJsonType(header(req, "content-type"))) throw new PlaneError(415, "unsupported-media", COPY.media);
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new PlaneError(400, "invalid", COPY.invalid);
  }
}

function collect(req: IncomingMessage, limit: number, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const fail = (error: PlaneError): void => {
      clearTimeout(timer);
      req.removeAllListeners("data");
      req.resume();
      reject(error);
    };
    const timer = setTimeout(() => fail(new PlaneError(408, "timeout", COPY.timeout)), timeoutMs);
    req.on("data", (chunk: Buffer) => {
      size += chunk.byteLength;
      if (size > limit) fail(new PlaneError(413, "too-large", COPY.tooLarge));
      else chunks.push(chunk);
    });
    req.on("end", () => {
      clearTimeout(timer);
      resolve(Buffer.concat(chunks).toString("utf8"));
    });
    req.on("error", () => fail(new PlaneError(400, "invalid", COPY.invalid)));
  });
}

/** A body, query or header value checked with its `.strict()` schema; 400 names the fields only. */
export function requireValid<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = parseInput(schema, value);
  if (!parsed.ok) throw new PlaneError(400, "invalid", COPY.invalid, parsed.paths);
  return parsed.value;
}

/** Every `fv_app` value across all Cookie headers (SC-3: a shadow cookie must not hide the real one). */
export function cookieValues(req: IncomingMessage, name = APP_COOKIE): readonly string[] {
  const lines = req.headersDistinct.cookie ?? [];
  return lines.flatMap((line) => line.split(";")).flatMap((pair) => {
    const eq = pair.indexOf("=");
    return eq > 0 && pair.slice(0, eq).trim() === name ? [pair.slice(eq + 1).trim()] : [];
  });
}

export function appTokenHeader(req: IncomingMessage): string | undefined {
  return header(req, APP_HEADER);
}

export function mintHeader(req: IncomingMessage): string | undefined {
  return header(req, MINT_HEADER);
}

export function sendEnvelope<T>(res: ServerResponse, status: number, body: ApiEnvelope<T>, headers: Readonly<Record<string, string | string[]>> = {}): void {
  const text = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "content-length": Buffer.byteLength(text), ...headers });
  res.end(text);
}

export function sendOk<T>(res: ServerResponse, data: T, headers: Readonly<Record<string, string | string[]>> = {}): void {
  sendEnvelope(res, 200, { ok: true, data }, headers);
}

export function sendError(res: ServerResponse, error: PlaneError): void {
  sendEnvelope(res, error.status, { ok: false, error: { code: error.code, message: error.text, ...(error.fields !== undefined ? { fields: error.fields } : {}), ...(error.heldBy !== undefined ? { heldBy: error.heldBy } : {}), ...(error.detail !== undefined ? { detail: error.detail } : {}) } });
}
