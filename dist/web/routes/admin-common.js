import { PlaneError, sendOk } from "../pipeline.js";
const NO_ADMIN = { es: "Este gateway no tiene esa sección.", en: "This gateway has no such section." };
/** SC-22: the 429 copy of the 6 key checks a minute per app session (Conectar and custom-API Comprobar). */
export const TOO_MANY_KEY_CHECKS = { es: "Demasiadas comprobaciones de claves; espera un minuto.", en: "Too many key checks; wait a minute." };
export function requireAdmin(services) {
    if (services.admin === undefined)
        throw new PlaneError(404, "not-found", NO_ADMIN);
    return services.admin;
}
/** Opens a hub `ui` prompt whose confirming "yes" runs `run`, and answers `awaiting-consent`. */
export function askThenRun(res, services, spec, run) {
    const prompt = services.consent.ask({ kind: spec.kind, card: spec.card, binding: { action: spec.action, target: spec.target }, confirmValue: "yes" }, run);
    sendOk(res, {
        status: "awaiting-consent",
        promptId: prompt.id,
        prompt: { id: prompt.id, kind: prompt.kind, card: prompt.card, ...(prompt.expiresAt !== undefined ? { expiresAt: prompt.expiresAt } : {}) },
    });
}
