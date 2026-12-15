import { z } from "zod";
import { isAgentRoute } from "../agent/gateway/agent-routes.js";
import { ensureDir, readTextIfExists, writeFileAtomic } from "../lib/fsx.js";
import { tr } from "../lib/lang.js";
import { freevibePaths } from "../lib/paths.js";
import { withFileLock } from "../lib/process-lock.js";
import { THEME_CHOICES } from "../tui/theme.js";
/** Range of the /ajustes step cost, in USD per premium request. */
export const MIN_STEP_USD = 0.05;
export const MAX_STEP_USD = 20;
/** Web spec §6.1: at most 20 recent projects. */
export const RECENT_PROJECTS_MAX = 20;
/** /modelo page 1 (spec 2026-12-11): the last models the user picked, at most this many. */
export const RECENT_MODELS_MAX = 3;
const roleAssignmentsSchema = z.object({
    architect: z.string().optional(),
    coder: z.string().optional(),
    advisor: z.string().optional(),
    worker: z.string().optional(),
    reviewer: z.string().optional(),
}).default({});
const appSchema = z.object({
    trustedFolders: z.record(z.string(), z.literal(true)).default({}),
    privacyAck: z.boolean().default(false),
    projectModels: z.record(z.string(), z.string()).default({}),
    mode: z.enum(["ask", "auto-edit", "auto", "plan"]).default("ask"),
    ui: z.enum(["auto", "rich", "plain"]).default("auto"),
    /** /theme: the terminal colours. Unset means auto; a name this version does not know is ignored. */
    theme: z.enum(THEME_CHOICES).optional().catch(undefined),
    thinking: z.boolean().default(false),
    stepCap: z.number().int().min(1).max(200).optional(),
    localNumCtx: z.number().int().min(512).max(1_048_576).optional(),
    shell: z.string().optional(),
    goal: z.string().max(2_000).optional(),
    tierPreference: z.enum(["balanced", "free-first", "best-quality"]).default("balanced"),
    effort: z.enum(["low", "medium", "high", "max"]).default("medium"),
    budgetUsd: z.number().nonnegative().max(10_000).optional(),
    /** /ajustes step cost: USD one premium request may cost (sizes its window); unset means $0.50. */
    maxStepUsd: z.number().min(MIN_STEP_USD).max(MAX_STEP_USD).optional(),
    autoAdvisor: z.boolean().default(true),
    autoSubtasks: z.boolean().default(true),
    sandboxNetwork: z.enum(["online", "offline"]).default("online"),
    /** "¿Prefieres la interfaz en español?" was shown once; never again. */
    spanishOffered: z.boolean().default(false),
    roleModels: roleAssignmentsSchema,
    /** Folders the web panel opened, newest first (web spec §6.1 Recientes; trust stays in trustedFolders). */
    recentProjects: z.array(z.object({ root: z.string().min(1), openedAt: z.number() })).max(RECENT_PROJECTS_MAX).optional(),
    /** D22: `!` commands from the browser (Ajustes › Agente); on unless set to false (parity). */
    webShell: z.boolean().optional(),
    /** Chat display only. Never controls permissions, routing, budget or execution. */
    conversationView: z.enum(["steps", "simple"]).optional(),
    /** The web onboarding (§5.7) was finished or skipped once. */
    webOnboarded: z.boolean().optional(),
    /** "Equipo de modelos" (/ajustes → Avanzado): roles, routes, fallbacks and helpers. Off: one model for everything. */
    modelTeam: z.boolean().default(false),
    /** An upgrade kept a customised team on and "your team stays on" was not shown yet (cleared once shown). */
    modelTeamNotice: z.literal(true).optional(),
    /** /modelo's recent models: newest first, no routes, read as `?? []` (withRecentModel keeps it short). */
    recentModels: z.array(z.string()).readonly().optional(),
});
export { CYCLE_MODES, hostModeAfterSandbox, modeFor, nextMode, PERMISSION_MODES } from "./modes.js";
/** app.json could not be used. The message is in the user's language, names the file and says what to do. */
export class AppStateFileError extends Error {
    text;
    file;
    constructor(text, file) {
        super(tr(text));
        this.text = text;
        this.file = file;
        this.name = "AppStateFileError";
    }
}
/**
 * Preferences that fall back to their default when the saved value is not understood: the default is
 * never less careful than what the user may have meant (mode asks, no folder is trusted). The rest
 * (spend caps, sandbox network, the browser shell, which models may be used) stop the app with a clear
 * message instead: guessing there could spend money or open something the user had closed.
 */
const SOFT_KEYS = new Set([
    "effort", "ui", "thinking", "stepCap", "localNumCtx", "shell", "goal", "mode", "trustedFolders", "privacyAck",
    "spanishOffered", "recentProjects", "webOnboarded", "modelTeam", "modelTeamNotice", "recentModels",
]);
/** The recent list after picking `ref`: it moves to the front once, at most RECENT_MODELS_MAX; a route is never recorded. */
export function withRecentModel(recent, ref) {
    const list = recent ?? [];
    if (isAgentRoute(ref))
        return list.slice(0, RECENT_MODELS_MAX);
    return [ref, ...list.filter((item) => item !== ref)].slice(0, RECENT_MODELS_MAX);
}
const STATE_COPY = {
    dropped: {
        en: "{file} has a setting freevibe does not understand ({key}: {value}). Using the default for now. Fix it with /settings.",
        es: "{file} tiene un ajuste que freevibe no entiende ({key}: {value}). Se usa el valor por defecto. Arréglalo con /ajustes.",
    },
    blocked: {
        en: "{file} has a setting freevibe cannot use ({key}: {value}). Fix that line, or delete it to go back to the default.",
        es: "{file} tiene un ajuste que freevibe no puede usar ({key}: {value}). Corrige esa línea, o bórrala para volver al valor por defecto.",
    },
    notJson: {
        en: "{file} is not valid JSON. Fix it, or delete it to start with the default preferences.",
        es: "{file} no es JSON válido. Corrígelo, o bórralo para empezar con las preferencias por defecto.",
    },
    notObject: {
        en: "{file} is not a list of settings ({ ... }). Fix it or delete it to start over.",
        es: "{file} no es una lista de ajustes ({ ... }). Corrígelo o bórralo para empezar de cero.",
    },
};
const fill = (text, values) => {
    const put = (line) => line.replace(/\{(\w+)\}/g, (whole, name) => values[name] ?? whole);
    return { en: put(text.en), es: put(text.es) };
};
const SHOWN_VALUE_MAX = 40;
/** A saved value as one short printable line. */
function shownValue(value) {
    const text = JSON.stringify(value) ?? "";
    const plain = text.replace(/[^\P{C}]/gu, "?");
    return plain.length > SHOWN_VALUE_MAX ? `${plain.slice(0, SHOWN_VALUE_MAX)}…` : plain;
}
const shownKey = (key) => key.replace(/[^\p{L}\p{N}_.\-$ ]/gu, "?").slice(0, SHOWN_VALUE_MAX);
/** A 0.5 app.json (no modelTeam key) whose team the user had customised: its roles, strategy, helpers or a route. */
function customisedTeam(saved, state) {
    return Object.values(state.roleModels).some((ref) => ref !== undefined)
        || state.tierPreference !== "balanced"
        || saved.autoAdvisor === false || saved.autoSubtasks === false
        || Object.values(state.projectModels).some((ref) => isAgentRoute(ref));
}
/**
 * The upgrade to one model for everything (spec 2026-12-11). A file with a modelTeam key is never migrated
 * again (every save writes it). Without the key, a customised 0.5 setup keeps the team on and owes one
 * notice, as a saved flag: another process (the trust card, the web, -p) may write app.json first.
 */
export function migrateModelTeam(raw, state) {
    const saved = typeof raw === "object" && raw !== null && !Array.isArray(raw) ? raw : {};
    if ("modelTeam" in saved || !customisedTeam(saved, state))
        return { state, kept: false };
    return { state: { ...state, modelTeam: true, modelTeamNotice: true }, kept: true };
}
/**
 * Reads app.json and says what it could not use. Broken JSON stops with an AppStateFileError that names
 * the file. One value freevibe does not understand: its default, with a notice, when that is safe
 * (SOFT_KEYS); otherwise an AppStateFileError that names the file, the key and the value.
 */
export async function readAppStateReport() {
    const file = freevibePaths().appState;
    const text = await readTextIfExists(file);
    if (text === undefined)
        return { state: migrateModelTeam({}, appSchema.parse({})).state, notices: [] };
    let raw;
    try {
        raw = JSON.parse(text);
    }
    catch {
        // Not guessed: the file may hold a spend cap or an offline sandbox, and defaults would drop them silently.
        throw new AppStateFileError(fill(STATE_COPY.notJson, { file }), file);
    }
    const whole = appSchema.safeParse(raw);
    if (whole.success)
        return { state: migrateModelTeam(raw, whole.data).state, notices: [] };
    if (typeof raw !== "object" || raw === null || Array.isArray(raw))
        throw new AppStateFileError(fill(STATE_COPY.notObject, { file }), file);
    const saved = raw;
    const bad = [...new Set(whole.error.issues.map((issue) => String(issue.path[0] ?? "")))];
    const describe = (key) => ({ file, key: shownKey(key), value: shownValue(saved[key]) });
    const blocking = bad.find((key) => !SOFT_KEYS.has(key));
    if (blocking !== undefined)
        throw new AppStateFileError(fill(STATE_COPY.blocked, describe(blocking)), file);
    const kept = Object.fromEntries(Object.entries(saved).filter(([key]) => !bad.includes(key)));
    // A garbled modelTeam is dropped like any soft key; the migration then decides from the rest.
    return { state: migrateModelTeam(kept, appSchema.parse(kept)).state, notices: bad.map((key) => fill(STATE_COPY.dropped, describe(key))) };
}
export async function readAppState() {
    return (await readAppStateReport()).state;
}
/** The notices of readAppStateReport alone, for the app's start; [] when the file cannot be used at all (readAppState says why). */
export async function appStateNotices() {
    try {
        return (await readAppStateReport()).notices;
    }
    catch {
        return [];
    }
}
// Serialize updates within this process (in order) and, through a lock file, with every other freevibe
// process (the TUI, the web daemon), so a trust save and a preference change cannot overwrite each other.
// Every update loads the latest file, under the lock, before applying its change.
let pending = Promise.resolve();
export function updateAppState(change) {
    const paths = freevibePaths();
    const update = pending.then(async () => {
        await ensureDir(paths.home, 0o700);
        return withFileLock(paths.appState, async () => {
            const state = appSchema.parse(change(await readAppState()));
            await writeFileAtomic(paths.appState, `${JSON.stringify(state, null, 2)}\n`, 0o600);
            return state;
        });
    });
    pending = update.catch(() => undefined);
    return update;
}
export function trustProject(root) {
    return updateAppState((state) => ({
        ...state,
        privacyAck: true,
        trustedFolders: { ...state.trustedFolders, [root]: true },
    }));
}
