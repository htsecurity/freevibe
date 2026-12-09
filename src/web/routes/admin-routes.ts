/**
 * The S8 admin routes (web spec §9 and the settings pages), appended to the plane's ROUTES table.
 * Every route answers 404 unless the plane was built with `admin` services (requireAdmin).
 */
import { INFO_ADMIN_ROUTES } from "./info-admin.js";
import { PROVIDER_KEY_ROUTES } from "./provider-keys.js";
import { PROVIDER_ROUTES } from "./providers.js";
import { SETTINGS_ADMIN_ROUTES } from "./settings-admin.js";
import { SYSTEM_ADMIN_ROUTES } from "./system-admin.js";
import { TOOLS_ADMIN_ROUTES } from "./tools-admin.js";
import type { RouteSpec } from "./types.js";

export const ADMIN_ROUTES: readonly RouteSpec[] = [
  ...PROVIDER_KEY_ROUTES,
  ...PROVIDER_ROUTES,
  ...SETTINGS_ADMIN_ROUTES,
  ...INFO_ADMIN_ROUTES,
  ...TOOLS_ADMIN_ROUTES,
  ...SYSTEM_ADMIN_ROUTES,
];
