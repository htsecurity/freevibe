/**
 * The gateway connection for the app (web spec §2.6, D13, SC-12): with the token no longer in `GET /`,
 * Chat rápido and Comparar get it from `POST /tools/connection/token {purpose:"page"}` (kept in memory by
 * the page), and "Mostrar"/"Copiar" use `purpose:"show"`, which is audited. Both are rate-limited per
 * app session. `GET /tools/connection` shows the base URL and a mask with no token characters.
 * `POST /tools/connection/rotate` asks `confirm/token-rotate` (F11); only the confirmed prompt saves a
 * new `config.token` and swaps it in, so the old key stops working on `/v1` at once.
 */
import { tokenRotateCard } from "../../agent/service/cards-confirm.js";
import { gatewayBaseUrl } from "../../lib/config.js";
import { PlaneError, requireValid, sendOk, WEB_SMALL_BODY_BYTES } from "../pipeline.js";
import type { AwaitingConsent, ConnectionInfo, ConnectionToken } from "../protocol.js";
import { connectionTokenBodySchema, emptyBodySchema } from "../schemas.js";
import type { RouteContext, RouteSpec } from "./types.js";

const NO_ROTATE = { es: "Este gateway no puede cambiar su clave.", en: "This gateway cannot change its key." } as const;
const TOO_MANY = { es: "Demasiadas peticiones de la clave; espera un minuto.", en: "Too many key requests; wait a minute." } as const;
const TOKEN_PREFIX = "fv-local-";

/** The token's fixed prefix and dots: no character of the secret part (D19). */
export function maskToken(token: string): string {
  return `${token.startsWith(TOKEN_PREFIX) ? TOKEN_PREFIX : ""}••••••••••••`;
}

function baseUrlOf(appOrigin: string): string {
  const url = new URL(appOrigin);
  return gatewayBaseUrl({ host: url.hostname === "[::1]" ? "::1" : "127.0.0.1", port: Number(url.port) });
}

async function info({ res, appOrigin, services }: RouteContext): Promise<void> {
  sendOk<ConnectionInfo>(res, { baseUrl: baseUrlOf(appOrigin), tokenMasked: maskToken(services.gatewayToken()) });
}

async function token({ res, body, session, services }: RouteContext): Promise<void> {
  const { purpose } = requireValid(connectionTokenBodySchema, body);
  const key = session?.key ?? "";
  const counter = purpose === "show" ? services.counters.tokenShow : services.counters.tokenPage;
  if (!counter.hit(key)) throw new PlaneError(429, "rate-limit", TOO_MANY);
  if (purpose === "show") await services.audit.write("token.show", {});
  sendOk<ConnectionToken>(res, { token: services.gatewayToken() });
}

async function rotate({ res, body, services }: RouteContext): Promise<void> {
  requireValid(emptyBodySchema, body);
  const rotateToken = services.rotateGatewayToken;
  if (rotateToken === undefined) throw new PlaneError(404, "not-found", NO_ROTATE);
  const prompt = services.consent.ask(
    { kind: "confirm/token-rotate", card: tokenRotateCard(), binding: { action: "token-rotate", target: "gateway" }, confirmValue: "yes" },
    async () => {
      await rotateToken();
      await services.audit.write("token.rotate", {});
    },
  );
  sendOk<AwaitingConsent>(res, {
    status: "awaiting-consent",
    promptId: prompt.id,
    prompt: { id: prompt.id, kind: prompt.kind, card: prompt.card, ...(prompt.expiresAt !== undefined ? { expiresAt: prompt.expiresAt } : {}) },
  });
}

export const CONNECTION_ROUTES: readonly RouteSpec[] = [
  { method: "GET", path: "/app/api/tools/connection", access: "session", handle: info },
  { method: "POST", path: "/app/api/tools/connection/token", access: "session", bodyLimit: WEB_SMALL_BODY_BYTES, handle: token },
  { method: "POST", path: "/app/api/tools/connection/rotate", access: "session", bodyLimit: WEB_SMALL_BODY_BYTES, handle: rotate },
];
