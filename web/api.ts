/**
 * The app plane from the page (web spec §2, SC-1, SC-3): every `/app/api/*` request carries the
 * HttpOnly cookie (same-origin credentials) and the `x-fv-app` header token kept in
 * `localStorage["freevibe.app"]`. Responses are checked by hand (envelope.ts).
 *
 * The cookie jar and localStorage are shared by every tab of this origin, so a second sign-in in the
 * same browser replaces both (S4-R1-01). On a 401 a tab first adopts a different token another tab
 * stored and retries once; only then does its session end, and `freevibe.app` is removed only while it
 * still holds the token that failed (compare-and-delete), never a newer tab's.
 */
import { APP_TOKEN_KEY, checks, parseEnvelope, validAppToken, type Exchanged, type PlaneResult } from "./envelope.js";
import { storageGet, storageRemove, storageSet } from "./storage.js";

/** `expired`: freevibe restarted (the token is not this process's); `ended`: the session ended here. */
export type SessionLossReason = "expired" | "ended" | "logout";

let appToken = validAppToken(storageGet(APP_TOKEN_KEY));
const lossListeners: ((reason: SessionLossReason) => void)[] = [];

export function hasAppSession(): boolean {
  return appToken !== undefined;
}

export function onSessionLost(listener: (reason: SessionLossReason) => void): void {
  lossListeners.push(listener);
}

function storedToken(): string | undefined {
  return validAppToken(storageGet(APP_TOKEN_KEY));
}

/** Ends this tab's session for `failed`, unless the tab already moved on to a newer token. */
function forget(failed: string | undefined, reason: SessionLossReason): void {
  if (failed === undefined || appToken !== failed) return;
  appToken = undefined;
  if (storedToken() === failed) storageRemove(APP_TOKEN_KEY);
  for (const listener of lossListeners) listener(reason);
}

type Method = "GET" | "POST" | "PUT" | "DELETE";

/** A 401's code as a loss: `session-ended` is this process's own token (logged out, idle, evicted, cookie gone). */
const lossFor = (code: string): SessionLossReason => (code === "session-ended" ? "ended" : "expired");

/** The code of a failed response's envelope ("malformed" when its body is not one). */
async function failureCode(response: Response): Promise<string> {
  let json: unknown;
  try {
    json = await response.json();
  } catch {
    json = undefined;
  }
  const result = parseEnvelope(response.status, json, () => undefined);
  return result.ok ? "malformed" : result.code;
}

async function send<T>(method: Method, path: string, check: (data: unknown) => T | undefined, body?: unknown, retried = false, keepalive = false, signal?:AbortSignal): Promise<PlaneResult<T>> {
  const sent = appToken;
  const headers: Record<string, string> = {};
  if (sent !== undefined) headers["x-fv-app"] = sent;
  if (body !== undefined) headers["content-type"] = "application/json";
  let response: Response;
  try {
    response = await fetch(path, { method, headers, keepalive, signal, credentials: "same-origin", cache: "no-store", ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  } catch {
    return { ok: false, status: 0, code: "network" };
  }
  let json: unknown;
  try {
    json = await response.json();
  } catch {
    json = undefined;
  }
  const result = parseEnvelope(response.status, json, check);
  if (result.ok || response.status !== 401 || !path.startsWith("/app/api/")) return result;
  // A 401 is answered before any handler runs, so sending the request again is safe.
  const newer = storedToken();
  if (!retried && newer !== undefined && newer !== sent) {
    if (appToken === sent) appToken = newer;
    return send(method, path, check, body, true, keepalive,signal);
  }
  forget(sent, lossFor(result.code));
  return result;
}

export function planeGet<T>(path: string, check: (data: unknown) => T | undefined): Promise<PlaneResult<T>> {
  return send("GET", path, check);
}

export function planePost<T>(path: string, body: unknown, check: (data: unknown) => T | undefined, keepalive = false,signal?:AbortSignal): Promise<PlaneResult<T>> {
  return send("POST", path, check, body, false, keepalive,signal);
}

export function planePut<T>(path: string, body: unknown, check: (data: unknown) => T | undefined): Promise<PlaneResult<T>> {
  return send("PUT", path, check, body);
}

/** `body`: what the route reads (S6 `DELETE /grants` names the grant); `{}` for the rest. */
export function planeDelete<T>(path: string, check: (data: unknown) => T | undefined, body: unknown = {}): Promise<PlaneResult<T>> {
  return send("DELETE", path, check, body);
}

/**
 * Opens an app-plane event stream (§2.7) with the header token and `x-fv-last-event`: the response when it
 * is a 200 stream, else its status (0 when the network failed). A 401 ends this tab's session as any other
 * app request does.
 */
export async function openPlaneStream(path: string, lastEvent: number | undefined, signal: AbortSignal): Promise<Response | number> {
  const sent = appToken;
  const headers: Record<string, string> = { accept: "text/event-stream" };
  if (sent !== undefined) headers["x-fv-app"] = sent;
  if (lastEvent !== undefined) headers["x-fv-last-event"] = String(lastEvent);
  let response: Response;
  try {
    response = await fetch(path, { headers, credentials: "same-origin", cache: "no-store", signal });
  } catch {
    return 0;
  }
  if (response.ok && response.body !== null) return response;
  if (response.status === 401) {
    const newer = storedToken();
    if (newer !== undefined && newer !== sent && appToken === sent) appToken = newer;
    else forget(sent, lossFor(await failureCode(response)));
  }
  return response.status;
}

/** SC-1: trades a launch code for an app session and keeps its token in this browser. */
export async function exchangeCode(code: string): Promise<PlaneResult<Exchanged>> {
  const result = await send("POST", "/app/auth/exchange", checks.exchange, { code });
  if (result.ok) {
    appToken = result.data.appToken;
    storageSet(APP_TOKEN_KEY, result.data.appToken);
  }
  return result;
}

/** §2.2 logout (F18): ends the server session and always removes `freevibe.app` here. */
export async function logout(): Promise<void> {
  // The browser's live session is the newest one stored (its cookie replaced the older ones).
  appToken = storedToken() ?? appToken;
  if (appToken !== undefined) await send("POST", "/app/auth/logout", checks.any, {});
  forget(appToken, "logout");
}
