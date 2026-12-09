/**
 * The CLI's requests to the daemon (web spec SC-2). node:http, not fetch: fetch adds
 * `sec-fetch-mode: cors`, which the mint route refuses by design, and it may resolve names. Requests go
 * to the exact IP literal of the canonical origin with that Host, never `localhost` (F6).
 */
import { request } from "node:http";

export interface LoopbackResponse {
  readonly status: number;
  readonly text: string;
}

export interface LoopbackRequest {
  readonly appOrigin: string;
  readonly method: "GET" | "POST";
  readonly path: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string;
  readonly timeoutMs: number;
}

const MAX_RESPONSE_BYTES = 64 * 1024;

/** Rejects on a network error, a timeout or an oversized answer. */
export function loopbackRequest(options: LoopbackRequest): Promise<LoopbackResponse> {
  const url = new URL(options.appOrigin);
  const host = url.hostname.replace(/^\[|\]$/gu, "");
  return new Promise((resolve, reject) => {
    const req = request({
      host, port: Number(url.port), method: options.method, path: options.path, setHost: false,
      headers: { host: url.host, ...(options.body !== undefined ? { "content-type": "application/json", "content-length": Buffer.byteLength(options.body) } : {}), ...(options.headers ?? {}) },
      timeout: options.timeoutMs,
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", reject);
    req.on("response", (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on("data", (chunk: Buffer) => {
        size += chunk.byteLength;
        if (size > MAX_RESPONSE_BYTES) req.destroy(new Error("too large"));
        else chunks.push(chunk);
      });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString("utf8") }));
      res.on("error", reject);
    });
    if (options.body !== undefined) req.write(options.body);
    req.end();
  });
}
