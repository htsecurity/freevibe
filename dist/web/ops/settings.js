/**
 * Ajustes (web spec §5.6, §2.6 settings): the view of app.json and config.json the pages read, the patch
 * the pages save, and the shell list (SC-16). Both files are written under their cross-process locks.
 */
import { readFile } from "node:fs/promises";
import { access, constants } from "node:fs/promises";
import { basename, isAbsolute } from "node:path";
import { readAppState, updateAppState } from "../../app/app-state.js";
import { loadConfig, updateConfigWith } from "../../lib/config.js";
export const fileSettingsStore = {
    readApp: readAppState,
    readConfig: loadConfig,
    updateApp: updateAppState,
    updateConfig: updateConfigWith,
};
export const AUTO_SHELL = "auto";
export function settingsView(app, config, lang) {
    return {
        lang,
        mode: app.mode,
        ...(app.stepCap !== undefined ? { stepCap: app.stepCap } : {}),
        ...(app.localNumCtx !== undefined ? { localNumCtx: app.localNumCtx } : {}),
        thinking: app.thinking,
        shell: app.shell ?? AUTO_SHELL,
        sandboxNetwork: app.sandboxNetwork,
        autoAdvisor: app.autoAdvisor,
        autoSubtasks: app.autoSubtasks,
        spanishOffered: app.spanishOffered,
        webShell: app.webShell ?? true,
        ...(app.conversationView ? { conversationView: app.conversationView } : {}),
        webOnboarded: app.webOnboarded ?? false,
        dashboardTokenInPage: config.dashboardTokenInPage,
        ...(app.maxStepUsd !== undefined ? { maxStepUsd: app.maxStepUsd } : {}),
    };
}
const NOT_APP_FIELDS = new Set(["lang", "dashboardTokenInPage", "shell"]);
/** The app.json fields of a patch; `shell: "auto"` clears the saved shell. */
export function appPatchOf(patch) {
    const rest = Object.fromEntries(Object.entries(patch).filter(([name]) => !NOT_APP_FIELDS.has(name)));
    const shell = patch.shell;
    return { ...rest, ...(shell !== undefined ? { shell: shell === AUTO_SHELL ? undefined : shell } : {}) };
}
export function applyAppPatch(state, patch) {
    const next = { ...state, ...patch };
    if (!("shell" in patch) || patch.shell !== undefined)
        return next;
    return Object.fromEntries(Object.entries(next).filter(([name]) => name !== "shell"));
}
/** Local-model settings restart the gateways (§8.3, D21), and the advisor and subtask switches the live projects; the rest apply on the next open. */
export function needsRestart(patch) {
    // S7 (§13 join): the advisor and subtask switches rebuild those tools, so live projects restart for them too.
    return patch.thinking !== undefined || patch.localNumCtx !== undefined || patch.autoAdvisor !== undefined || patch.autoSubtasks !== undefined;
}
/** The field names a patch changes, for the audit line (never values). */
export function patchFields(patch) {
    return Object.keys(patch).sort().join(",");
}
async function isExecutable(path) {
    try {
        await access(path, constants.X_OK);
        return true;
    }
    catch {
        return false;
    }
}
/** SC-16: the shells in /etc/shells that exist and run here, as absolute paths. */
export async function detectShells(etcShells = "/etc/shells", platform = process.platform) {
    if (platform === "win32")
        return [];
    let text;
    try {
        text = await readFile(etcShells, "utf8");
    }
    catch {
        return [];
    }
    const listed = [...new Set(text.split("\n").map((line) => line.trim()).filter((line) => line !== "" && !line.startsWith("#") && isAbsolute(line)))];
    const checked = await Promise.all(listed.map(async (path) => ((await isExecutable(path)) ? [{ path, label: basename(path) }] : [])));
    return checked.flat();
}
