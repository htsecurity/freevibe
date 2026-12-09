import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { UserConfig } from "../lib/config.js";

/**
 * The gateway can spend every free quota you have, so it only talks to your own machine:
 *  - it listens on loopback only (enforced by the config schema);
 *  - the Host header must be a loopback name (blocks DNS rebinding from websites);
 *  - browser requests must come from the dashboard's own origin or one you allowed;
 *  - API calls need the local token, which tools get from `freevibe configure`.
 * There is no wildcard CORS.
 */

export type Verdict = { ok: true } | { ok: false; status: number; message: string };

export function allowedHosts(port: number): Set<string> {
  return new Set([`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`]);
}

export function ownOrigins(port: number): Set<string> {
  return new Set([`http://127.0.0.1:${port}`, `http://localhost:${port}`, `http://[::1]:${port}`]);
}

/** Step 2 of the request pipeline (web spec §3.2): the Host must be a loopback name with this port. */
export function checkHost(req: IncomingMessage, config: Pick<UserConfig, "port">): Verdict {
  const host = req.headers.host?.toLowerCase();
  if (!host || !allowedHosts(config.port).has(host)) {
    return { ok: false, status: 421, message: "freevibe only answers on 127.0.0.1 / localhost." };
  }
  return { ok: true };
}

/** The gateway plane's Origin rule (never used for `/app/*`, which has its own, web spec §3.2 step 3.5). */
export function checkOrigin(req: IncomingMessage, config: Pick<UserConfig, "port" | "allowedOrigins">): Verdict {
  const origin = req.headers.origin;
  if (origin !== undefined && !isAllowedOrigin(origin, config)) {
    return { ok: false, status: 403, message: `Origin ${origin} is not allowed. Add it to allowedOrigins in ~/.freevibe/config.json if you trust it.` };
  }
  return { ok: true };
}

export function checkHostAndOrigin(req: IncomingMessage, config: Pick<UserConfig, "port" | "allowedOrigins">): Verdict {
  const host = checkHost(req, config);
  return host.ok ? checkOrigin(req, config) : host;
}

export function isAllowedOrigin(origin: string, config: Pick<UserConfig, "port" | "allowedOrigins">): boolean {
  const normalized = origin.toLowerCase().replace(/\/+$/, "");
  if (ownOrigins(config.port).has(normalized)) return true;
  return config.allowedOrigins.some((item) => item.toLowerCase().replace(/\/+$/, "") === normalized);
}

export function isExtraOrigin(origin: string | undefined, config: Pick<UserConfig, "port" | "allowedOrigins">): boolean {
  if (!origin) return false;
  return !ownOrigins(config.port).has(origin.toLowerCase()) && isAllowedOrigin(origin, config);
}

/** Reads the token from `Authorization: Bearer …` or `x-api-key` (some tools use the latter). */
export function presentedToken(req: IncomingMessage): string | undefined {
  const auth = req.headers.authorization;
  if (auth) {
    const match = /^Bearer\s+(.+)$/i.exec(auth.trim());
    if (match?.[1]) return match[1].trim();
  }
  const apiKey = req.headers["x-api-key"];
  if (typeof apiKey === "string" && apiKey.trim().length > 0) return apiKey.trim();
  return undefined;
}

export function tokenMatches(presented: string | undefined, expected: string): boolean {
  if (!presented) return false;
  const a = Buffer.from(presented);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
