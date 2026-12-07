import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import type { LookupAddress, LookupAllOptions, LookupOneOptions } from "node:dns";
import { Readable } from "node:stream";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";

/**
 * A GET that connects only to the address it validated. `fetch` resolves the host again after any
 * check we make, so a DNS answer that changes in between (rebinding) could reach a private
 * address. Node's http/https accept a `lookup` hook: it resolves once, refuses the request when
 * any address is not allowed, and hands that same address to the socket. Redirects are never
 * followed here; the caller re-validates every hop.
 */

export interface PinnedAddress {
  readonly address: string;
  readonly family: number;
}

export type ResolveAll = (hostname: string) => Promise<readonly PinnedAddress[]>;

type LookupCallback = (error: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void;
type LookupHook = (hostname: string, options: LookupOneOptions | LookupAllOptions | number, callback: LookupCallback) => void;

/** The error code of a request refused because its host resolves to a disallowed address. */
export const PRIVATE_ADDRESS_CODE = "EPRIVATEADDR";

function refusal(hostname: string): NodeJS.ErrnoException {
  const error: NodeJS.ErrnoException = new Error(`Refused to connect to ${hostname}: it resolves to a local or private network address.`);
  error.code = PRIVATE_ADDRESS_CODE;
  return error;
}

/** A `lookup` hook that resolves with `resolve`, refuses when `isAllowed` rejects any address, and pins the result. */
export function pinnedLookup(resolve: ResolveAll, isAllowed: (address: string) => boolean): LookupHook {
  return (hostname, options, callback) => {
    resolve(hostname).then(
      (addresses) => {
        if (addresses.length === 0 || addresses.some((a) => !isAllowed(a.address))) {
          callback(refusal(hostname), "");
          return;
        }
        const wantsAll = typeof options === "object" && options.all === true;
        if (wantsAll) {
          callback(null, addresses.map((a) => ({ address: a.address, family: a.family })));
          return;
        }
        const first = addresses[0];
        callback(null, first?.address ?? "", first?.family ?? 4);
      },
      (error: unknown) => callback(error instanceof Error ? error : new Error(String(error)), ""),
    );
  };
}

/** Content encodings we ask for and undo, like `fetch` does (pages are several times smaller). */
const ACCEPT_ENCODING = "gzip, deflate, br";

function decoded(res: IncomingMessage): Readable {
  const encoding = String(res.headers["content-encoding"] ?? "").trim().toLowerCase();
  if (encoding === "gzip" || encoding === "x-gzip") return res.pipe(createGunzip());
  if (encoding === "deflate") return res.pipe(createInflate());
  if (encoding === "br") return res.pipe(createBrotliDecompress());
  return res;
}

function headersOf(res: IncomingMessage, wasDecoded: boolean): Headers {
  const headers = new Headers();
  for (const [name, value] of Object.entries(res.headers)) {
    if (value === undefined) continue;
    // The body below is already decoded: its encoding and length headers no longer apply.
    if (wasDecoded && (name === "content-encoding" || name === "content-length")) continue;
    for (const v of Array.isArray(value) ? value : [value]) headers.append(name, v);
  }
  return headers;
}

/** Same call shape as `fetch` for the GETs web_fetch makes; the socket only reaches allowed addresses. */
export function createPinnedFetch(resolve: ResolveAll, isAllowed: (address: string) => boolean): typeof fetch {
  const lookup = pinnedLookup(resolve, isAllowed);
  const pinned = (input: string | URL | Request, init?: RequestInit): Promise<Response> => new Promise((done, fail) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
    const send = url.protocol === "https:" ? httpsRequest : url.protocol === "http:" ? httpRequest : undefined;
    if (!send) {
      fail(new Error(`Unsupported protocol ${url.protocol}`));
      return;
    }
    const headers: Record<string, string> = { "accept-encoding": ACCEPT_ENCODING };
    new Headers(init?.headers).forEach((value, name) => { headers[name] = value; });
    const req = send(url, { method: init?.method ?? "GET", headers, lookup, ...(init?.signal ? { signal: init.signal } : {}) }, (res) => {
      const status = res.statusCode ?? 502;
      const stream = decoded(res);
      stream.on("error", () => res.destroy());
      // A Response with a null-body status must not be given a body.
      const body = status === 204 || status === 304 ? null : (Readable.toWeb(stream) as ReadableStream<Uint8Array>);
      done(new Response(body, { status, statusText: res.statusMessage ?? "", headers: headersOf(res, stream !== res) }));
    });
    req.on("error", fail);
    req.end();
  });
  return pinned as typeof fetch;
}
