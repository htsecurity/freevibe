/**
 * Exact HTTP requests for the app-plane security tests. Node's fetch adds `sec-fetch-mode: cors` and
 * merges headers, so these tests use node:http: the Host, Origin, Cookie and Sec-Fetch-* headers are
 * exactly the ones given, and several Cookie headers can be sent.
 */
import { request, type OutgoingHttpHeaders } from "node:http";

export interface RawResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  readonly text: string;
}

export interface RawRequest {
  readonly method?: string;
  readonly path: string;
  readonly headers?: OutgoingHttpHeaders;
  /** Raw header pairs, when a header must repeat (two Cookie lines). Replaces `headers`. */
  readonly rawHeaders?: readonly (readonly [string, string])[];
  readonly body?: string;
}

export function rawRequest(port: number, options: RawRequest, host = "127.0.0.1"): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const raw = options.rawHeaders;
    const headers: OutgoingHttpHeaders | string[] = raw
      ? [...(raw.some(([name]) => name.toLowerCase() === "host") ? [] : ["host", `127.0.0.1:${port}`]), ...raw.flatMap(([name, value]) => [name, value])]
      : { host: `127.0.0.1:${port}`, ...(options.headers ?? {}) };
    const req = request({ host, port, method: options.method ?? "GET", path: options.path, headers, setHost: false });
    req.on("response", (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, text: Buffer.concat(chunks).toString("utf8") }));
      res.on("error", reject);
    });
    req.on("error", reject);
    if (options.body !== undefined) req.write(options.body);
    req.end();
  });
}

/** The parsed JSON envelope of a response. */
export function jsonOf(response: RawResponse): Record<string, unknown> {
  return JSON.parse(response.text) as Record<string, unknown>;
}

/** `name=value` pairs from Set-Cookie. */
export function setCookies(response: RawResponse): readonly string[] {
  const value = response.headers["set-cookie"];
  return value === undefined ? [] : Array.isArray(value) ? value : [value];
}

/** `headers` without the named ones. */
export function without(headers: Readonly<Record<string, string>>, ...names: readonly string[]): Record<string, string> {
  return Object.fromEntries(Object.entries(headers).filter(([name]) => !names.includes(name)));
}
