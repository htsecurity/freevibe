/**
 * Privacidad and Uso y cuotas (web spec §5.6): read-only views of the runtime and of the daemon gateway's
 * usage store. "Actualizar" does what the TUI's `/uso` refresh does: re-reads the usage files every
 * process writes (`UsageStore.refresh`), asks OpenRouter's key endpoint when an OpenRouter key is set, and
 * rebuilds the rows (S8-R2-01).
 */
import { privacyRows } from "../ops/providers.js";
import { usageRows } from "../ops/usage.js";
import { requireValid, sendOk, WEB_SMALL_BODY_BYTES } from "../pipeline.js";
import { emptyBodySchema } from "../schemas.js";
import { requireAdmin } from "./admin-common.js";
async function rows(admin) {
    const gateway = admin.options.gateway?.();
    return usageRows(await admin.runtime(), gateway !== undefined ? { usage: gateway.usage, cooldowns: gateway.cooldowns } : {}, admin.clock());
}
async function usage({ res, services }) {
    sendOk(res, await rows(requireAdmin(services)));
}
async function refreshUsage({ res, body, services }) {
    const admin = requireAdmin(services);
    requireValid(emptyBodySchema, body);
    const gateway = admin.options.gateway?.();
    if (gateway !== undefined) {
        await gateway.usage.refresh();
        await admin.pollOpenRouterKey(await admin.runtime(), gateway.usage);
    }
    sendOk(res, await rows(admin));
}
async function privacy({ res, services }) {
    sendOk(res, privacyRows(await requireAdmin(services).runtime()));
}
export const INFO_ADMIN_ROUTES = [
    { method: "GET", path: "/app/api/usage", access: "session", handle: usage },
    { method: "POST", path: "/app/api/usage/refresh", access: "session", bodyLimit: WEB_SMALL_BODY_BYTES, handle: refreshUsage },
    { method: "GET", path: "/app/api/privacy", access: "session", handle: privacy },
];
