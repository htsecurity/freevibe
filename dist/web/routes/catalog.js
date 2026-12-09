/**
 * `POST /app/api/system/catalog-update` (web spec §2.6, P29, P100): opens `confirm/catalog-update` on the
 * hub consent desk; only "yes" downloads the catalog, then every live project's gateway restarts (D21: now
 * when idle, after the running turn otherwise). `GET` answers the last outcome, which the page reads after
 * its answer (the answer route waits for the action).
 */
import { catalogUpdateCard } from "../../agent/service/cards-catalog.js";
import { requireValid, sendOk, WEB_SMALL_BODY_BYTES } from "../pipeline.js";
import { emptyBodySchema } from "../schemas.js";
const PATH = "/app/api/system/catalog-update";
async function ask({ res, body, services }) {
    requireValid(emptyBodySchema, body);
    const prompt = services.consent.ask({ kind: "confirm/catalog-update", card: catalogUpdateCard(), binding: { action: "catalog-update", target: "catalog" }, confirmValue: "yes" }, async () => {
        const outcome = await services.catalog.run();
        await services.audit.write("catalog.update", { ok: outcome.ok });
        if (outcome.ok)
            services.hub.restartAll("providers");
    });
    sendOk(res, {
        status: "awaiting-consent",
        promptId: prompt.id,
        prompt: { id: prompt.id, kind: prompt.kind, card: prompt.card, ...(prompt.expiresAt !== undefined ? { expiresAt: prompt.expiresAt } : {}) },
    });
}
async function last({ res, services }) {
    const outcome = services.catalog.last();
    sendOk(res, outcome !== undefined ? { last: outcome } : {});
}
export const CATALOG_ROUTES = [
    { method: "GET", path: PATH, access: "session", handle: last },
    { method: "POST", path: PATH, access: "session", bodyLimit: WEB_SMALL_BODY_BYTES, handle: ask },
];
