/**
 * `PUT /app/api/settings` (web spec §2.6, P80): the language switch saves `config.lang`, so the TUI and
 * `-p` speak the language picked in the web. A plane with admin services (serve/start, S8) hands the full
 * patch to settings-admin.ts, S7's fields (context, thinking, advisor, subtasks) included. Without them,
 * S7's fields arrive without `lang` and go to agent-settings.ts, and the language takes only `{lang}` (strict).
 */
import { requireValid, sendOk, WEB_SMALL_BODY_BYTES } from "../pipeline.js";
import { settingsLangBodySchema } from "../schemas.js";
import { isAgentSettingsBody, saveAgentSettings } from "./agent-settings.js";
import { saveSettings } from "./settings-admin.js";
async function save(context) {
    if (context.services.admin !== undefined)
        return saveSettings(context);
    if (isAgentSettingsBody(context.body))
        return saveAgentSettings(context);
    const { res, body, services } = context;
    const { lang } = requireValid(settingsLangBodySchema, body);
    await services.saveLang(lang);
    await services.audit.write("settings.change", { fields: "lang" });
    sendOk(res, { lang, restart: "none" });
}
export const SETTINGS_ROUTES = [
    { method: "PUT", path: "/app/api/settings", access: "session", bodyLimit: WEB_SMALL_BODY_BYTES, handle: save },
];
