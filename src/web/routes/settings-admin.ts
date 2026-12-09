/**
 * Ajustes (web spec §5.6, §2.6 settings) with the admin services: `GET /settings`, the shell list (SC-16)
 * and the full `PUT /settings` patch. A shell must be one of the list detected now (or "auto"); `mode`
 * never takes `full` (schema). The audit line names the fields, never their values. Local-model fields and
 * the page-token switch restart the gateways (§1.7).
 */
import type { AdminServices } from "../admin.js";
import { PlaneError, requireValid, sendOk } from "../pipeline.js";
import type { SettingsSavedView, SettingsView, ShellOption } from "../protocol-admin.js";
import { settingsPatchBodySchema, type SettingsPatchBody } from "../schemas-admin.js";
import { applyAppPatch, appPatchOf, AUTO_SHELL, needsRestart, patchFields, settingsView } from "../ops/settings.js";
import { requireAdmin } from "./admin-common.js";
import type { PlaneServices, RouteContext, RouteSpec } from "./types.js";

const COPY = {
  shell: { es: "Ese shell no está en la lista de este equipo.", en: "That shell is not in this computer's list." },
} as const;

async function currentView(admin: AdminServices, services: PlaneServices): Promise<SettingsView> {
  const [app, config] = await Promise.all([admin.settings.readApp(), admin.settings.readConfig()]);
  return settingsView(app, config, services.lang());
}

async function read({ res, services }: RouteContext): Promise<void> {
  sendOk<SettingsView>(res, await currentView(requireAdmin(services), services));
}

async function shells({ res, services }: RouteContext): Promise<void> {
  sendOk<readonly ShellOption[]>(res, await requireAdmin(services).shells());
}

async function checkShell(admin: AdminServices, shell: string | undefined): Promise<void> {
  if (shell === undefined || shell === AUTO_SHELL) return;
  const listed = await admin.shells();
  if (!listed.some((option) => option.path === shell)) throw new PlaneError(400, "invalid", COPY.shell, ["shell"]);
}

async function writePatch(admin: AdminServices, services: PlaneServices, patch: SettingsPatchBody): Promise<void> {
  if (patch.lang !== undefined) await services.saveLang(patch.lang);
  const appPatch = appPatchOf(patch);
  if (Object.keys(appPatch).length > 0) await admin.settings.updateApp((state) => applyAppPatch(state, appPatch));
  const tokenInPage = patch.dashboardTokenInPage;
  if (tokenInPage !== undefined) await admin.settings.updateConfig((config) => ({ ...config, dashboardTokenInPage: tokenInPage }));
}

/** `PUT /app/api/settings` when the plane has admin services (settings.ts delegates here). */
export async function saveSettings({ res, body, services }: RouteContext): Promise<void> {
  const admin = requireAdmin(services);
  const patch = requireValid(settingsPatchBodySchema, body);
  await checkShell(admin, patch.shell);
  await writePatch(admin, services, patch);
  await services.audit.write("settings.change", { fields: patchFields(patch) });
  const restart = needsRestart(patch) || patch.dashboardTokenInPage !== undefined ? await admin.reload("settings") : "none";
  sendOk<SettingsSavedView>(res, { ...(await currentView(admin, services)), restart });
}

export const SETTINGS_ADMIN_ROUTES: readonly RouteSpec[] = [
  { method: "GET", path: "/app/api/settings", access: "session", handle: read },
  { method: "GET", path: "/app/api/settings/shells", access: "session", handle: shells },
];
