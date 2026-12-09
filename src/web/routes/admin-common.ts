/**
 * Helpers of the S8 routes: the admin services (404 when the plane has none) and the `awaiting-consent`
 * answer of a route that asks first (§2.9; until S5's `/app/api/events` the prompt rides in the answer).
 */
import type { CardSpec } from "../../agent/service/card-spec.js";
import type { PromptKind } from "../../agent/service/prompt-broker.js";
import type { AdminServices } from "../admin.js";
import { PlaneError, sendOk } from "../pipeline.js";
import type { AwaitingConsent } from "../protocol.js";
import type { PlaneServices } from "./types.js";
import type { ServerResponse } from "node:http";

const NO_ADMIN = { es: "Este gateway no tiene esa sección.", en: "This gateway has no such section." } as const;

/** SC-22: the 429 copy of the 6 key checks a minute per app session (Conectar and custom-API Comprobar). */
export const TOO_MANY_KEY_CHECKS = { es: "Demasiadas comprobaciones de claves; espera un minuto.", en: "Too many key checks; wait a minute." } as const;

export function requireAdmin(services: PlaneServices): AdminServices {
  if (services.admin === undefined) throw new PlaneError(404, "not-found", NO_ADMIN);
  return services.admin;
}

export interface AskSpec {
  readonly kind: PromptKind;
  readonly card: CardSpec;
  readonly action: string;
  readonly target: string;
}

/** Opens a hub `ui` prompt whose confirming "yes" runs `run`, and answers `awaiting-consent`. */
export function askThenRun(res: ServerResponse, services: PlaneServices, spec: AskSpec, run: () => Promise<void>): void {
  const prompt = services.consent.ask({ kind: spec.kind, card: spec.card, binding: { action: spec.action, target: spec.target }, confirmValue: "yes" }, run);
  sendOk<AwaitingConsent>(res, {
    status: "awaiting-consent",
    promptId: prompt.id,
    prompt: { id: prompt.id, kind: prompt.kind, card: prompt.card, ...(prompt.expiresAt !== undefined ? { expiresAt: prompt.expiresAt } : {}) },
  });
}
