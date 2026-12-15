/**
 * Ajustes (web spec §5.6, §2.6 settings): the view of app.json and config.json the pages read, the patch
 * the pages save, and the shell list (SC-16). Both files are written under their cross-process locks.
 */
import { readFile } from "node:fs/promises";
import { access, constants } from "node:fs/promises";
import { basename, isAbsolute } from "node:path";
import { readAppState, updateAppState, type AppState } from "../../app/app-state.js";
import { loadConfig, updateConfigWith, type UserConfig } from "../../lib/config.js";
import type { ShellOption, SettingsView } from "../protocol-admin.js";
import type { SettingsPatchBody } from "../schemas-admin.js";
import type { WireLang } from "../protocol.js";

export interface SettingsStore {
  readApp(): Promise<AppState>;
  readConfig(): Promise<UserConfig>;
  updateApp(change: (state: AppState) => AppState): Promise<AppState>;
  updateConfig(change: (config: UserConfig) => UserConfig): Promise<UserConfig>;
}

export const fileSettingsStore: SettingsStore = {
  readApp: readAppState,
  readConfig: loadConfig,
  updateApp: updateAppState,
  updateConfig: updateConfigWith,
};

export const AUTO_SHELL = "auto";

export function settingsView(app: AppState, config: UserConfig, lang: WireLang): SettingsView {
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
    ...(app.conversationView ? {conversationView:app.conversationView} : {}),
    webOnboarded: app.webOnboarded ?? false,
    dashboardTokenInPage: config.dashboardTokenInPage,
    ...(app.maxStepUsd !== undefined ? { maxStepUsd: app.maxStepUsd } : {}),
  };
}

type AppPatch = Omit<SettingsPatchBody, "lang" | "dashboardTokenInPage" | "shell"> & { readonly shell?: string | undefined };

const NOT_APP_FIELDS: ReadonlySet<string> = new Set(["lang", "dashboardTokenInPage", "shell"]);

/** The app.json fields of a patch; `shell: "auto"` clears the saved shell. */
export function appPatchOf(patch: SettingsPatchBody): AppPatch {
  const rest = Object.fromEntries(Object.entries(patch).filter(([name]) => !NOT_APP_FIELDS.has(name))) as Omit<AppPatch, "shell">;
  const shell = patch.shell;
  return { ...rest, ...(shell !== undefined ? { shell: shell === AUTO_SHELL ? undefined : shell } : {}) };
}

export function applyAppPatch(state: AppState, patch: AppPatch): AppState {
  const next: AppState = { ...state, ...patch };
  if (!("shell" in patch) || patch.shell !== undefined) return next;
  return Object.fromEntries(Object.entries(next).filter(([name]) => name !== "shell")) as AppState;
}

/** Local-model settings restart the gateways (§8.3, D21), and the advisor and subtask switches the live projects; the rest apply on the next open. */
export function needsRestart(patch: SettingsPatchBody): boolean {
  // S7 (§13 join): the advisor and subtask switches rebuild those tools, so live projects restart for them too.
  return patch.thinking !== undefined || patch.localNumCtx !== undefined || patch.autoAdvisor !== undefined || patch.autoSubtasks !== undefined;
}

/** The field names a patch changes, for the audit line (never values). */
export function patchFields(patch: SettingsPatchBody): string {
  return Object.keys(patch).sort().join(",");
}

async function isExecutable(path: string): Promise<boolean> {
  try {
    await access(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** SC-16: the shells in /etc/shells that exist and run here, as absolute paths. */
export async function detectShells(etcShells = "/etc/shells", platform: NodeJS.Platform = process.platform): Promise<readonly ShellOption[]> {
  if (platform === "win32") return [];
  let text: string;
  try {
    text = await readFile(etcShells, "utf8");
  } catch {
    return [];
  }
  const listed = [...new Set(text.split("\n").map((line) => line.trim()).filter((line) => line !== "" && !line.startsWith("#") && isAbsolute(line)))];
  const checked = await Promise.all(listed.map(async (path) => ((await isExecutable(path)) ? [{ path, label: basename(path) }] : [])));
  return checked.flat();
}
