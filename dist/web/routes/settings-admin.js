import { PlaneError, requireValid, sendOk } from "../pipeline.js";
import { settingsPatchBodySchema } from "../schemas-admin.js";
import { applyAppPatch, appPatchOf, AUTO_SHELL, needsRestart, patchFields, settingsView } from "../ops/settings.js";
import { requireAdmin } from "./admin-common.js";
const COPY = {
    shell: { es: "Ese shell no está en la lista de este equipo.", en: "That shell is not in this computer's list." },
};
async function currentView(admin, services) {
    const [app, config] = await Promise.all([admin.settings.readApp(), admin.settings.readConfig()]);
    return settingsView(app, config, services.lang());
}
async function read({ res, services }) {
    sendOk(res, await currentView(requireAdmin(services), services));
}
async function shells({ res, services }) {
    sendOk(res, await requireAdmin(services).shells());
}
async function checkShell(admin, shell) {
    if (shell === undefined || shell === AUTO_SHELL)
        return;
    const listed = await admin.shells();
    if (!listed.some((option) => option.path === shell))
        throw new PlaneError(400, "invalid", COPY.shell, ["shell"]);
}
async function writePatch(admin, services, patch) {
    if (patch.lang !== undefined)
        await services.saveLang(patch.lang);
    const appPatch = appPatchOf(patch);
    if (Object.keys(appPatch).length > 0)
        await admin.settings.updateApp((state) => applyAppPatch(state, appPatch));
    const tokenInPage = patch.dashboardTokenInPage;
    if (tokenInPage !== undefined)
        await admin.settings.updateConfig((config) => ({ ...config, dashboardTokenInPage: tokenInPage }));
}
/** `PUT /app/api/settings` when the plane has admin services (settings.ts delegates here). */
export async function saveSettings({ res, body, services }) {
    const admin = requireAdmin(services);
    const patch = requireValid(settingsPatchBodySchema, body);
    await checkShell(admin, patch.shell);
    await writePatch(admin, services, patch);
    await services.audit.write("settings.change", { fields: patchFields(patch) });
    const restart = needsRestart(patch) || patch.dashboardTokenInPage !== undefined ? await admin.reload("settings") : "none";
    sendOk(res, { ...(await currentView(admin, services)), restart });
}
export const SETTINGS_ADMIN_ROUTES = [
    { method: "GET", path: "/app/api/settings", access: "session", handle: read },
    { method: "GET", path: "/app/api/settings/shells", access: "session", handle: shells },
];
