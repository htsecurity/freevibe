/**
 * §2.2 auth routes (SC-1, SC-2, SC-3, SC-22, F10):
 * - GET /app/auth/challenge: stateless, no per-client limit (one HMAC each);
 * - POST /app/auth/mint: the CLI's route, authenticated by x-fv-mint; only valid headers count against
 *   the 20/min limit, so another user cannot use it up;
 * - POST /app/auth/exchange: a live code always passes; only failures are limited, and past the limit
 *   each failure waits before its 401;
 * - POST /app/auth/logout.
 * Successful mints, exchanges and logouts are audited; refused ones are not (another user could fill the log).
 */
import { redactValue } from "../../agent/service/event-redact.js";
import { APP_COOKIE, mintHeader, PlaneError, requireValid, sendOk, WEB_SMALL_BODY_BYTES } from "../pipeline.js";
import type { ChallengeResponse, ExchangeResponse, LogoutResponse, MintResponse } from "../protocol.js";
import { authExchangeBodySchema, authMintBodySchema, challengeQuerySchema, token32Schema } from "../schemas.js";
import { randomToken } from "../auth.js";
import { HubError } from "../hub.js";
import type { PlaneServices, RouteContext, RouteSpec } from "./types.js";

const COPY = {
  badProof: { es: "No se ha podido comprobar la petición.", en: "The request could not be verified." },
  nonceExpired: { es: "El desafío ha caducado; vuelve a pedirlo.", en: "The challenge expired; ask for a new one." },
  tooMany: { es: "Demasiadas peticiones; espera un momento.", en: "Too many requests; wait a moment." },
  badCode: {
    es: "Ese código no vale o ha caducado. Vuelve a abrir el panel con `freevibe web`.",
    en: "That code is not valid or has expired. Open the panel again with `freevibe web`.",
  },
} as const;

/** fv_app (SC-3): HttpOnly, SameSite=Strict, Path=/app/, no Secure (http loopback). */
function sessionCookie(sid: string): string {
  return `${APP_COOKIE}=${sid}; HttpOnly; SameSite=Strict; Path=/app/`;
}

const CLEARED_COOKIE = `${APP_COOKIE}=; HttpOnly; SameSite=Strict; Path=/app/; Max-Age=0`;

async function challenge({ url, res, services }: RouteContext): Promise<void> {
  const query = requireValid(challengeQuerySchema, Object.fromEntries(url.searchParams));
  sendOk<ChallengeResponse>(res, services.auth.challenge(query.n));
}

async function mint({ req, res, body, services }: RouteContext): Promise<void> {
  const header = token32Schema.safeParse(mintHeader(req));
  const input = requireValid(authMintBodySchema, body);
  if (!header.success || !services.auth.validMintHeader(input.serverNonce, header.data)) throw new PlaneError(403, "forbidden", COPY.badProof);
  if (!services.counters.mint.hit("mint")) throw new PlaneError(429, "rate-limit", COPY.tooMany);
  const result = services.auth.mint(input.serverNonce, header.data, {
    ...(input.folder !== undefined ? { folder: input.folder } : {}),
    ...(input.redirectFile !== undefined ? { redirectFile: input.redirectFile } : {}),
  });
  if (!result.ok) throw result.reason === "bad-proof" ? new PlaneError(403, "forbidden", COPY.badProof) : new PlaneError(409, "nonce-expired", COPY.nonceExpired);
  await services.audit.write("auth.mint", { folder: input.folder !== undefined });
  sendOk<MintResponse>(res, { code: result.code });
}

async function exchange({ res, body, services }: RouteContext): Promise<void> {
  const { code } = requireValid(authExchangeBodySchema, body);
  const result = services.auth.isLiveCode(code) ? services.auth.exchange(code) : { ok: false as const };
  if (!result.ok) {
    if (!services.counters.exchangeFailures.hit("exchange")) await services.sleep(services.limits.exchangeFailureDelayMs);
    throw new PlaneError(401, "auth", COPY.badCode);
  }
  if (result.redirectFile !== undefined) await services.removeRedirectFile(result.redirectFile);
  await services.audit.write("auth.exchange", { folder: result.launchFolder !== undefined });
  const launchChain = result.launchFolder !== undefined ? await openLaunchFolder(services, result.launchFolder, result.key) : undefined;
  const headers: Record<string, string> = services.auth.cookieMode === "cookie+header" ? { "set-cookie": sessionCookie(result.sid) } : {};
  sendOk<ExchangeResponse>(res, { appToken: result.appToken, expiresAt: result.expiresAt, opensFolder: result.launchFolder !== undefined, ...(launchChain !== undefined ? { launchChain } : {}) }, headers);
}

/**
 * §6.1 "From the terminal": the folder `freevibe web <folder>` bound to the code is gated after the
 * exchange as a hub chain, so its cards appear in the page that just opened. The outcome is the launching
 * session's alone (S5-R2-05): it goes to that session's open hub streams, outside the shared replay ring,
 * or, when none is open yet, waits for its first one. Resolves to the chain's id (S5-R3-04): the exchange
 * hands it to the launching tab alone, and every card of the chain carries it. When the folder's chain is
 * already running (the user closed the tab on its card and ran the command again), that running chain's id
 * (S5-R4-02); it resolves as soon as the chain is joined or started, never waiting for a card or the outcome.
 */
function openLaunchFolder(services: PlaneServices, folder: string, sessionKey: string): Promise<string> {
  const fresh = randomToken(16);
  const settle = (event: Parameters<PlaneServices["launches"]["set"]>[1]): void => {
    const frame = { seq: services.hubEvents.lastSeq(), at: Date.now(), e: redactValue(event, { redact: services.redact }) };
    if (services.sse.sendTo("hub", sessionKey, frame) === 0) services.launches.set(sessionKey, event);
  };
  return new Promise<string>((resolve) => {
    void services.hub.open({ path: folder, chain: fresh, onChain: resolve }).then(
      (answer) => {
        resolve(fresh);
        if (answer.status === "open") settle({ type: "project-opened", pid: answer.pid });
      },
      (error: unknown) => {
        resolve(fresh);
        const reason = error instanceof HubError && (error.code === "locked" || error.code === "limit" || error.code === "cancelled" || error.code === "refused") ? error.code : "failed";
        settle({ type: "project-open-failed", reason, ...(error instanceof HubError && error.heldBy !== undefined ? { heldBy: error.heldBy } : {}) });
      },
    );
  });
}

async function logout({ res, session, services }: RouteContext): Promise<void> {
  if (session !== undefined) services.auth.logout(session);
  await services.audit.write("auth.logout", {});
  sendOk<LogoutResponse>(res, { loggedOut: true }, { "set-cookie": CLEARED_COOKIE });
}

export const AUTH_ROUTES: readonly RouteSpec[] = [
  { method: "GET", path: "/app/auth/challenge", access: "public", handle: challenge },
  { method: "POST", path: "/app/auth/mint", access: "mint", bodyLimit: WEB_SMALL_BODY_BYTES, handle: mint },
  { method: "POST", path: "/app/auth/exchange", access: "public", bodyLimit: WEB_SMALL_BODY_BYTES, handle: exchange },
  { method: "POST", path: "/app/auth/logout", access: "session", bodyLimit: WEB_SMALL_BODY_BYTES, handle: logout },
];
